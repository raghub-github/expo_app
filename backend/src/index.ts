import Fastify from "fastify";
import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import fastifyRawBody from "fastify-raw-body";
import swagger from "@fastify/swagger";
import swaggerUi from "@fastify/swagger-ui";
import { serializerCompiler, validatorCompiler, ZodTypeProvider } from "fastify-type-provider-zod";
import { ulid } from "ulid";
import dns from "node:dns";
import { loadEnv } from "./config/loadEnv.js";
import { isTransientDbError, hasTransientDbCause } from "./lib/db/is-transient-db-error.js";
import { rejectionFields } from "./lib/unhandled-rejection-log.js";
import { isDbConnectionError } from "./db/client.js";
import { getEnv } from "./config/env.js";
import { healthRoutes } from "./routes/health.routes.js";
import { attachmentsRoutes } from "./routes/attachments.routes.js";
import { authRoutes } from "./modules/auth/auth.routes.js";
import { riderRoutes } from "./modules/rider/rider.routes.js";
import { onboardingRoutes } from "./modules/onboarding/onboarding.routes.js";
import { storageRoutes } from "./modules/storage/storage.routes.js";
import { paymentRoutes } from "./modules/payment/payment.routes.js";
import { meRoutes } from "./modules/me/me.routes.js";
import { meWalletRoutes } from "./modules/me/me.wallet.routes.js";
import { meAppHealthRoutes } from "./modules/me/me.app-health.routes.js";
import { meLegalConsentRoutes } from "./modules/me/me.legal-consent.routes.js";
import { supportRoutes } from "./modules/support/support.routes.js";
import { customerSupportRoutes } from "./modules/customer-support/customer-support.routes.js";
import { merchantRoutes } from "./modules/merchants/merchant.routes.js";
import { merchantReportRoutes } from "./modules/merchants/merchant-report.routes.js";
import { bookmarkRoutes } from "./modules/bookmarks/bookmark.routes.js";
import { hiddenStoresRoutes } from "./modules/hidden-stores/hidden-stores.routes.js";
import { vegModeRoutes } from "./modules/veg-mode/veg-mode.routes.js";
import { orderRoutes } from "./modules/orders/order.routes.js";
import { rideRoutes } from "./modules/rides/ride.routes.js";
import { billingModule } from "./modules/billing/billing.routes.js";
import { addressRoutes } from "./modules/addresses/address.routes.js";
import { savedPlacesRoutes } from "./modules/saved-places/saved-places.routes.js";
import { locationSearchRoutes } from "./modules/location-search/location-search.routes.js";
import { distanceRoutes, distanceModule } from "./modules/distance/distance.routes.js";
import { geoRoutes } from "./modules/geo/geo.routes.js";
import { preventServicesRoutes } from "./modules/prevent-services/index.js";
import { deliveryRateCardModule } from "./modules/delivery-rate-card/deliveryRateCard.routes.js";
import { plansRoutes } from "./modules/plans/plans.routes.js";
import { merchantPartnerRoutes } from "./modules/merchant-partner/merchant-partner.routes.js";
import { kotPrintRoutes } from "./modules/kot-print/kot-print.routes.js";
import { isKotPrintEngineEnabled } from "./modules/kot-print/kot-print.flags.js";
import { commissionPartnerRoutes } from "./modules/commission/commission.partner.routes.js";
import { etaRoutes } from "./modules/eta/eta.routes.js";
import { billingDebugRoutes } from "./modules/billing/billing.debug.routes.js";
import { runStoreScheduleTick, runStoreScheduleTickForStore } from "./modules/merchant-partner/store-schedule-engine.js";
import { runOrderAcceptanceTimeoutTick } from "./services/order-acceptance-timeout.js";
import { runOrderAutoAcceptTick } from "./services/order-auto-accept.js";
import { runRideSearchTimeoutTick } from "./services/ride-search-timeout.js";
import { runParcelSearchTimeoutTick } from "./services/parcel-search-timeout.js";
import { runRiderTrackingWatchdogTick } from "./lib/rider-tracking-watchdog.service.js";
import { runOrderDispatchWaveTick } from "./lib/order-dispatch-tick.js";
import { withLock, closeRedis, setRedisObserver, startInvalidationListener, redisHealth, pingRedis } from "@gatimitra/redis";
import { startCacheVersionPoller } from "./lib/cache-versions.js";
import { registerCommissionVersionListener } from "./modules/commission/commission.cache.js";
import { timingSafeEqual } from "node:crypto";
import { runAllPaymentReconcilersLocked } from "./lib/payment/reconcile-all.js";
import { incrCounter, renderPrometheus } from "@gatimitra/logger";
import { merchantMenuRoutes } from "./modules/merchant-menu/merchant-menu.routes.js";
import { pushRoutes } from "./modules/push/push.routes.js";
import { notificationRoutes, notificationInternalRoutes, startScheduledPoller, startNotificationRetryPoller, startReminderPoller, registerDomainEventHandlers } from "./modules/notifications/index.js";
import { startHotZoneReconciler } from "./lib/hot-zones/hot-zone-reconciler.js";
import { startRideOnlineQrReconciler } from "./modules/rides/ride-online-qr-reconciler.js";
import { startParcelSettlementReconciler } from "./lib/postpaid-settlement-reconciler.js";
import { startRiderEarningReconciler } from "./lib/rider-earning-reconciler.js";
import { verificationAdminRoutes } from "./modules/verification/routes/admin.routes.js";
import { cashfreeHeaderWebhookRoutes, cashfreeBodySignedWebhookRoutes } from "./modules/verification/routes/webhook.routes.js";
import { offersRoutes } from "./modules/offers/offers.routes.js";
import { customerSubscriptionModule } from "./modules/subscription/customer-subscription.routes.js";
import { errorHandler } from "./plugins/errorHandler.js";
import { TRUSTED_PROXY_CIDRS, isInternalCallerIp } from "./lib/http/client-ip.js";
import { dbSlotRequest } from "./plugins/db-slot-request.js";
import { requestLogger } from "./plugins/requestLogger.js";
import { responseCompression } from "./plugins/responseCompression.js";
import { attachmentUrlSigning } from "./plugins/attachmentUrlSigning.js";
import { getDb } from "./db/client.js";
import { runCompetitorSnapshotsTick } from "./services/merchant-competitor-snapshots-tick.js";
import { runMerchantRankingMetricsRefresh } from "./modules/store-ranking/metrics-refresh.js";
import { runOrderSideEffectsReconcile } from "./lib/order-side-effects-reconciler.js";
import { runCancellationAutoBlockReconcile } from "./lib/rider-cancellation-auto-block.service.js";

loadEnv();
// Prefer IPv4 — corporate/VPN DNS64 (64:ff9b::*) often yields ENOTFOUND/unreachable for Supabase/Redis.
dns.setDefaultResultOrder("ipv4first");
const env = getEnv();

const app = Fastify({
  logger:
    env.NODE_ENV === "production"
      ? { level: "info" }
      : {
          level: "debug",
          transport: {
            target: "pino-pretty",
            options: {
              colorize: true,
              translateTime: "SYS:standard",
              ignore: "pid,hostname",
              singleLine: false,
              sync: true,
            },
          },
        },
  requestIdLogLabel: "requestId",
  genReqId: () => ulid(),
  // Behind nginx: resolve request.ip to the REAL client (see lib/http/client-ip.ts).
  // Without this every public request looked like nginx's Docker IP, so the
  // rate limiter below was one bucket for the entire platform (prod outage).
  trustProxy: [...TRUSTED_PROXY_CIDRS],
}).withTypeProvider<ZodTypeProvider>();

// Tell Fastify how to compile Zod schemas for validation + serialization.
app.setValidatorCompiler(validatorCompiler);
app.setSerializerCompiler(serializerCompiler);

// Register plugins
await app.register(errorHandler);
await app.register(dbSlotRequest);
await app.register(requestLogger);
// gzip/br for JSON + Server-Timing (after requestLogger so it reuses the request start time).
// Sign private attachment URLs in JSON before compression turns the body into bytes.
await app.register(attachmentUrlSigning);
await app.register(responseCompression);
await app.register(helmet, { global: true });
await app.register(cors, {
  origin: true,
  credentials: true,
  maxAge: 86400,
});

await app.register(rateLimit, {
  // PER REAL CLIENT IP (trustProxy above). Headroom for carrier-grade NAT,
  // where many phones share one public IPv4.
  max: env.NODE_ENV === "production" ? 1200 : 2000,
  timeWindow: "1 minute",
  // Containers on the Docker network (dashboard, workers, healthcheck) are not
  // the public — never throttle them. Public traffic always resolves to its
  // real (public) peer, so this cannot be reached by spoofing headers.
  allowList: (request) => isInternalCallerIp(request.ip),
  errorResponseBuilder: (request, context) => {
    return {
      // @fastify/rate-limit THROWS this object. Without statusCode the global
      // error handler fell through to 500, so every throttled request looked
      // like a server crash to the apps (and they retried even harder).
      statusCode: context.statusCode,
      error: "rate_limit_exceeded",
      message: `Rate limit exceeded. Max ${context.max} requests per configured window.`,
      requestId: request.id,
      retryAfter: Math.ceil(context.ttl / 1000),
    };
  },
});

/** Needed for Supabase Send SMS hook signature verification (`POST /v1/auth/supabase-send-sms`). */
await app.register(fastifyRawBody, {
  field: "rawBody",
  global: false,
  encoding: "utf8",
  runFirst: true,
  routes: [],
});

await app.register(swagger, {
  openapi: {
    info: {
      title: "GatiMitra API",
      version: "v1",
    },
      servers: [{ url: env.API_BASE_URL ?? "http://localhost:3000" }],
  },
});

await app.register(swaggerUi, {
  routePrefix: "/docs",
});

// GET / — browsers and health probes often hit the origin; JSON API is under /v1.
app.get("/", async () => ({
  ok: true,
  service: "gatimitra-api",
  v1: "/v1",
  health: "/v1/health",
  docs: "/docs",
}));

await app.register(healthRoutes, { prefix: "/v1" });
await app.register(attachmentsRoutes, { prefix: "/v1" });

// Public DigiLocker return lives on onboarding routes:
//   GET /v1/onboarding/digilocker-return  (config.skipAuth)
// Do not re-register it here — duplicates break Fastify boot.

// Public Razorpay checkout page (no auth) – used by customer app WebView.
// Load checkout.js first, then open payment so the Razorpay modal (UPI/cards/wallets) actually appears.
// Helmet global CSP blocks external scripts by default — override it here to allow Razorpay's CDN.
app.get("/v1/razorpay-checkout", {
  config: {
    helmet: {
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'", "'unsafe-inline'", "https://checkout.razorpay.com"],
          frameSrc: ["https://checkout.razorpay.com", "https://api.razorpay.com"],
          connectSrc: ["'self'", "https://*.razorpay.com", "https://lumberjack.razorpay.com"],
          imgSrc: ["'self'", "data:", "https://checkout.razorpay.com"],
          styleSrc: ["'self'", "'unsafe-inline'"],
        },
      },
    },
  },
}, async (req, reply) => {
  const q = req.query as Record<string, string | undefined>;
  const orderId = q.order_id ?? "";
  const keyId = q.key_id ?? "";
  const amount = q.amount ?? "0";
  const successUrl = q.success_url ?? "gatimitra://pay-success";
  const cancelUrl = q.cancel_url ?? "gatimitra://pay-cancel";
  // Prefill is required for UPI Collect to render. Phone must be 10-digit Indian mobile.
  const prefillContact = (q.prefill_contact ?? "").replace(/\D/g, "").slice(-10);
  const prefillEmail = q.prefill_email ?? "";
  const prefillName = q.prefill_name ?? "";
  const themeColor = q.theme_color ?? "#16a34a";
  const html = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8"/>
  <meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no"/>
  <title>Complete payment</title>
  <style>
    body { font-family: system-ui, sans-serif; margin: 0; padding: 24px; background: #fff; display: flex; flex-direction: column; align-items: center; justify-content: center; min-height: 100vh; box-sizing: border-box; }
    .msg { color: #64748b; font-size: 15px; margin-top: 12px; }
    .err { color: #dc2626; font-size: 14px; margin-top: 12px; text-align: center; }
  </style>
</head>
<body>
  <p class="msg" id="status">Opening Razorpay…</p>
  <p class="err" id="err" style="display:none;"></p>
  <script>
(function() {
  var order_id = ${JSON.stringify(orderId)};
  var key_id = ${JSON.stringify(keyId)};
  var amount = ${JSON.stringify(amount)};
  var success_url = ${JSON.stringify(successUrl)};
  var cancel_url = ${JSON.stringify(cancelUrl)};
  var prefill_contact = ${JSON.stringify(prefillContact)};
  var prefill_email = ${JSON.stringify(prefillEmail)};
  var prefill_name = ${JSON.stringify(prefillName)};
  var theme_color = ${JSON.stringify(themeColor)};
  var statusEl = document.getElementById("status");
  var errEl = document.getElementById("err");

  function showErr(msg) {
    if (statusEl) statusEl.style.display = "none";
    if (errEl) { errEl.textContent = msg; errEl.style.display = "block"; }
  }

  if (!order_id || !key_id || amount === "0") {
    showErr("Invalid payment parameters. Please try again from the app.");
    return;
  }

  function openCheckout() {
    if (typeof Razorpay === "undefined") {
      showErr("Razorpay failed to load. Check your connection and try again.");
      return;
    }
    try {
      // Pass NO method or config.display.blocks restrictions - let Razorpay show
      // ALL payment methods enabled in the dashboard (UPI / UPI Intent / Cards / EMI /
      // Netbanking / Wallets / Pay Later / QR). Restricting blocks here was hiding
      // UPI / UPI Apps in the customer-app checkout earlier.
      var options = {
        key: key_id,
        amount: Number(amount),
        currency: "INR",
        order_id: order_id,
        name: "GatiMitra",
        description: "Order payment",
        // Prefill is REQUIRED for UPI Collect to render. Phone must be 10-digit Indian mobile.
        // Without prefill.contact, Razorpay hides UPI Collect even on accounts that have UPI enabled.
        prefill: {
          contact: prefill_contact || "",
          email: prefill_email || "",
          name: prefill_name || ""
        },
        notes: { source: "gatimitra-system-browser-checkout" },
        theme: { color: theme_color || "#16a34a" },
        retry: { enabled: true, max_count: 3 },
        send_sms_hash: true,
        remember_customer: true,
        handler: function(r) {
          var u = success_url + (success_url.indexOf("?") >= 0 ? "&" : "?") +
            "razorpay_payment_id=" + encodeURIComponent(r.razorpay_payment_id) +
            "&razorpay_order_id=" + encodeURIComponent(r.razorpay_order_id) +
            "&razorpay_signature=" + encodeURIComponent(r.razorpay_signature);
          window.location.href = u;
        },
        modal: { confirm_close: true, ondismiss: function() { window.location.href = cancel_url; } }
      };
      var rzp = new Razorpay(options);
      rzp.on("payment.failed", function(resp) {
        try {
          var desc = (resp && resp.error && resp.error.description) ? resp.error.description : "";
          if (desc && errEl) { errEl.textContent = desc; errEl.style.display = "block"; }
        } catch (e) { /* noop */ }
        setTimeout(function() { window.location.href = cancel_url; }, 400);
      });
      rzp.open();
      if (statusEl) statusEl.textContent = "Choose payment method below…";
    } catch (e) {
      showErr("Could not open payment: " + (e && e.message ? e.message : "Please try again."));
    }
  }

  if (typeof Razorpay !== "undefined") {
    openCheckout();
    return;
  }
  var s = document.createElement("script");
  s.src = "https://checkout.razorpay.com/v1/checkout.js";
  s.async = true;
  s.onload = function() { openCheckout(); };
  s.onerror = function() { showErr("Could not load Razorpay. Check your internet connection."); };
  document.head.appendChild(s);
})();
  </script>
</body>
</html>`;
  return reply.type("text/html").send(html);
});

// Internal: execute an order refund that the dashboard already recorded.
// Called by the dashboard's /api/orders/[orderId]/refunds proxy right after
// it inserts the `order_refunds` row. Routes the refund to Razorpay / customer
// wallet / COD-noop / mixed depending on the original payment_gateway.
//
// Auth: X-Internal-Secret == INTERNAL_API_TOKEN (dashboard already vouches
// for the acting agent via Supabase; this shared secret is the network gate).
// Also accepts BACKEND_SCHEDULE_TICK_SECRET for backward-compat with ops
// scripts that already have that value handy.
app.post<{
  Params: { orderId: string };
  Body: {
    refundId: number;
    refundAmount: number;
    refundReason: string;
    actor?: {
      actorSystemUserId?: number | null;
      actorEmail?: string | null;
      actorName?: string | null;
      actorRole?: string | null;
      actorIp?: string | null;
      actorUserAgent?: string | null;
    };
  };
}>("/v1/internal/orders/:orderId/refund/execute", async (req, reply) => {
  const internalSecret = process.env.INTERNAL_API_TOKEN;
  const tickSecret = process.env.BACKEND_SCHEDULE_TICK_SECRET;
  const header = String(req.headers["x-internal-secret"] ?? "");
  if (!header || (header !== internalSecret && header !== tickSecret)) {
    return reply.code(401).send({ error: "unauthorized" });
  }
  const orderId = Number((req.params as { orderId: string }).orderId);
  if (!Number.isInteger(orderId) || orderId < 1) {
    return reply.code(400).send({ error: "invalid_order_id" });
  }
  const body = (req.body ?? {}) as Record<string, unknown>;
  const refundId = Number(body.refundId);
  const refundAmount = Number(body.refundAmount);
  const refundReason = String(body.refundReason ?? "").trim();
  if (!Number.isInteger(refundId) || refundId < 1) {
    return reply.code(400).send({ error: "invalid_refund_id" });
  }
  if (!Number.isFinite(refundAmount) || refundAmount < 0) {
    return reply.code(400).send({ error: "invalid_refund_amount" });
  }
  const actor = ((body.actor as Record<string, unknown>) ?? {}) as Record<string, unknown>;
  try {
    const { executeOrderRefund } = await import(
      "./modules/orders/order-refund-executor.js"
    );
    const result = await executeOrderRefund({
      refundId,
      orderCoreId: orderId,
      refundAmount,
      refundReason: refundReason || "order refund",
      actor: {
        actorSystemUserId: actor.actorSystemUserId != null ? Number(actor.actorSystemUserId) : null,
        actorEmail: actor.actorEmail != null ? String(actor.actorEmail) : null,
        actorName: actor.actorName != null ? String(actor.actorName) : null,
        actorRole: actor.actorRole != null ? String(actor.actorRole) : null,
        actorIp: actor.actorIp != null ? String(actor.actorIp) : null,
        actorUserAgent: actor.actorUserAgent != null ? String(actor.actorUserAgent) : null,
      },
    });
    return reply.send({ ok: true, result });
  } catch (e) {
    req.log.error({ err: e, orderId, refundId }, "order_refund_execute_failed");
    return reply.code(500).send({ error: "execute_failed" });
  }
});

// Internal: auto-refund a cancelled order — CREATES the order_refunds row and
// executes it (Razorpay / wallet / COD-noop) in one call.
//
// Why this exists: the Partner Site records merchant cancellations by writing
// orders_food/orders_core DIRECTLY in its own Next.js routes, so it never reaches
// merchant-food-orders.service (the one place a merchant/system cancel normally
// auto-refunds). Without this hop the portal only stamped refund INTENT
// (order_cancellation refund_status=pending) and the customer never got paid back.
//
// Policy (who gets money back automatically):
//   • system / auto-cancel            → full refund (or admin rule amount)
//   • merchant (store) cancel/reject  → full refund (or admin rule amount)
//   • rider-caused cancel             → full refund (fault only decides who is debited)
//   • customer cancel                 → full refund only pre-accept (food.order-cancel.service);
//                                       this internal hop still rejects actorRole=customer
//   • agent/admin                     → honor financial-rule amount; skip when silent /
//                                       pending_approval / cancel_without_refund
//
// Callers should run the financial rule engine first, then pass amount when the
// rule matched. Omit amount for a full refund of what the customer paid.
//
// Idempotent: autoRefundOnCancellation reclaims hollow Completed/NOOP rows
// (no wallet/gateway movement) then re-executes; otherwise no-ops when a real
// non-failed refund already exists — retries / double webhooks can't double-pay.
//
// Auth: X-Internal-Secret == INTERNAL_API_TOKEN (or BACKEND_SCHEDULE_TICK_SECRET).
app.post<{
  Params: { orderId: string };
  Body: {
    reason?: string;
    actorEmail?: string | null;
    actorRole?: string | null;
    /** Optional override. Omit for a full refund of what the customer paid. */
    amount?: number | null;
  };
}>("/v1/internal/orders/:orderId/auto-refund", async (req, reply) => {
  const internalSecret = process.env.INTERNAL_API_TOKEN;
  const tickSecret = process.env.BACKEND_SCHEDULE_TICK_SECRET;
  const header = String(req.headers["x-internal-secret"] ?? "");
  if (!header || (header !== internalSecret && header !== tickSecret)) {
    return reply.code(401).send({ error: "unauthorized" });
  }
  const orderId = Number((req.params as { orderId: string }).orderId);
  if (!Number.isInteger(orderId) || orderId < 1) {
    return reply.code(400).send({ error: "invalid_order_id" });
  }
  const body = (req.body ?? {}) as Record<string, unknown>;
  const actorRole = String(body.actorRole ?? "system").trim().toLowerCase();

  const { triggerOrderAutoRefundAfterCancel } = await import(
    "./lib/trigger-order-auto-refund.js"
  );
  const { shouldAutoRefundForCancellationActor } = await import(
    "./lib/auto-refund-on-cancellation.js"
  );

  // Customer-initiated cancellations must never auto-refund.
  if (!shouldAutoRefundForCancellationActor(actorRole)) {
    return reply.send({ ok: true, skipped: "customer_cancellation_no_auto_refund" });
  }

  const rawAmount = body.amount != null ? Number(body.amount) : NaN;
  try {
    const outcome = await triggerOrderAutoRefundAfterCancel({
      orderCoreId: orderId,
      reason: String(body.reason ?? "").trim() || "Order cancelled",
      actorEmail: body.actorEmail != null ? String(body.actorEmail) : null,
      actorRole,
      amount: Number.isFinite(rawAmount) && rawAmount > 0 ? rawAmount : null,
    });
    req.log.info({ orderId, actorRole, outcome }, "order_auto_refund_result");
    return reply.send({ ok: true, outcome });
  } catch (e) {
    req.log.error({ err: e, orderId }, "order_auto_refund_failed");
    return reply.code(500).send({ error: "auto_refund_failed" });
  }
});

app.post<{ Params: { reviewId: string } }>(
  "/v1/internal/reviews/:reviewId/notify-customer-reply",
  async (req, reply) => {
    const internalSecret = process.env.INTERNAL_API_TOKEN;
    const tickSecret = process.env.BACKEND_SCHEDULE_TICK_SECRET;
    const header = String(req.headers["x-internal-secret"] ?? "");
    if (!header || (header !== internalSecret && header !== tickSecret)) {
      return reply.code(401).send({ error: "unauthorized" });
    }
    const reviewId = Number(req.params.reviewId);
    if (!Number.isInteger(reviewId) || reviewId < 1) {
      return reply.code(400).send({ error: "invalid_review_id" });
    }
    try {
      const { getSql } = await import("./db/client.js");
      const { notifyCustomerStoreReviewReply } = await import(
        "./lib/customer-review-reply-notify.js"
      );
      await notifyCustomerStoreReviewReply(getSql(), { reviewId });
      return reply.send({ ok: true });
    } catch (e) {
      req.log.error({ err: e, reviewId }, "customer_review_reply_notify_failed");
      return reply.code(500).send({ error: "notify_failed" });
    }
  }
);

/** Constant-time compare of the X-Internal-Secret header against the configured secrets. */
function internalSecretMatches(header: unknown): boolean {
  const given = Buffer.from(String(header ?? ""), "utf8");
  if (given.length === 0) return false;
  for (const secret of [process.env.INTERNAL_API_TOKEN, process.env.BACKEND_SCHEDULE_TICK_SECRET]) {
    const want = Buffer.from(String(secret ?? "").trim(), "utf8");
    if (want.length > 0 && want.length === given.length && timingSafeEqual(want, given)) return true;
  }
  return false;
}

// Internal: Redis connection state for worker/ops health checks. Reads the
// existing connections' state (no new connection per probe); `?ping=1` adds one
// bounded PING on the command connection. Never returns keys, values or URLs.
app.get("/v1/internal/redis-health", async (req, reply) => {
  if (!internalSecretMatches(req.headers["x-internal-secret"])) {
    return reply.code(401).send({ error: "unauthorized" });
  }
  const wantPing = String((req.query as { ping?: string } | undefined)?.ping ?? "") === "1";
  const health = redisHealth();
  const pingMs = wantPing ? await pingRedis() : undefined;
  reply.header("cache-control", "no-store");
  return reply.send({ ...health, ...(wantPing ? { pingMs } : {}) });
});

// Internal: manually trigger the merchant subscription lifecycle tick.
// Runs the same reminders + renewals + expired notices the 10-min interval
// runs — useful for on-demand testing (from a script, from ops) and for
// external cron systems that prefer to control the schedule themselves.
// Auth: X-Internal-Secret header == BACKEND_SCHEDULE_TICK_SECRET.
app.post("/v1/internal/merchant-subscription/lifecycle-tick", async (req, reply) => {
  const secret = process.env.BACKEND_SCHEDULE_TICK_SECRET;
  if (!secret || (req.headers["x-internal-secret"] as string) !== secret) {
    return reply.code(401).send({ error: "unauthorized" });
  }
  try {
    const { runMerchantSubscriptionLifecycleTick } = await import(
      "./modules/merchant-partner/merchant-subscription-lifecycle.js"
    );
    const result = await runMerchantSubscriptionLifecycleTick();
    return reply.send({ ok: true, result });
  } catch (e) {
    req.log.error({ err: e }, "merchant_subscription_lifecycle_tick_failed");
    return reply.code(500).send({ error: "lifecycle_tick_failed" });
  }
});

// Internal: trigger schedule tick for a store (e.g. after operating hours updated from dashboard).
// Requires X-Internal-Secret header to match BACKEND_SCHEDULE_TICK_SECRET. Used so store open/close
// is re-evaluated immediately when hours are changed outside the backend (e.g. dashboard PATCH).
const scheduleTickInflight = new Map<number, Promise<void>>();

app.post<{ Params: { storeId: string } }>("/v1/internal/stores/:storeId/schedule-tick", async (req, reply) => {
  const secret = process.env.BACKEND_SCHEDULE_TICK_SECRET;
  if (!secret || (req.headers["x-internal-secret"] as string) !== secret) {
    return reply.code(401).send({ error: "unauthorized" });
  }
  const storeId = Number((req.params as { storeId: string }).storeId);
  if (!Number.isInteger(storeId) || storeId < 1) {
    return reply.code(400).send({ error: "invalid_store_id" });
  }
  try {
    const existing = scheduleTickInflight.get(storeId);
    if (existing) {
      await existing;
      return reply.send({ ok: true, coalesced: true });
    }
    const run = (async () => {
      await runStoreScheduleTickForStore(storeId, req.log);
      const { markStoreScheduleTickDone } = await import(
        "./modules/merchant-partner/partner-store-status-snapshot.js"
      );
      markStoreScheduleTickDone(storeId);
    })();
    scheduleTickInflight.set(storeId, run);
    try {
      await run;
    } finally {
      if (scheduleTickInflight.get(storeId) === run) scheduleTickInflight.delete(storeId);
    }
    return reply.send({ ok: true });
  } catch (e) {
    req.log.error({ err: e, storeId }, "schedule_tick_failed");
    return reply.code(500).send({ error: "schedule_tick_failed" });
  }
});

// Internal: flush expired unaccepted orders for one store (partner portal open).
app.post<{ Params: { storeId: string } }>(
  "/v1/internal/stores/:storeId/sync-acceptance-timeout",
  async (req, reply) => {
    const secret = process.env.BACKEND_SCHEDULE_TICK_SECRET;
    if (!secret || (req.headers["x-internal-secret"] as string) !== secret) {
      return reply.code(401).send({ error: "unauthorized" });
    }
    const storeId = Number((req.params as { storeId: string }).storeId);
    if (!Number.isInteger(storeId) || storeId < 1) {
      return reply.code(400).send({ error: "invalid_store_id" });
    }
    try {
      const { syncOrderAcceptanceTimeoutForStore } = await import(
        "./services/order-acceptance-timeout.js"
      );
      const { cancelled, auto_accepted } = await syncOrderAcceptanceTimeoutForStore(storeId, req.log);
      return reply.send({ cancelled, auto_accepted, store_id: storeId });
    } catch (e) {
      req.log.error({ err: e, storeId }, "sync_acceptance_timeout_failed");
      return reply.code(500).send({ error: "sync_failed", cancelled: 0 });
    }
  }
);

// Internal: authoritative partner/merchant surface status (schedule tick + postgres read).
app.get<{ Params: { storeId: string } }>("/v1/internal/stores/:storeId/partner-status", async (req, reply) => {
  const secret = process.env.BACKEND_SCHEDULE_TICK_SECRET;
  if (!secret || (req.headers["x-internal-secret"] as string) !== secret) {
    return reply.code(401).send({ error: "unauthorized" });
  }
  const storeId = Number((req.params as { storeId: string }).storeId);
  if (!Number.isInteger(storeId) || storeId < 1) {
    return reply.code(400).send({ error: "invalid_store_id" });
  }
  try {
    const { buildPartnerStoreStatusSnapshot } = await import(
      "./modules/merchant-partner/partner-store-status-snapshot.js"
    );
    // No withDbSlot — wrapping schedule-tick here held all slots for 10s+ and
    // caused cascading database_slot_timeout (Partner dual 30s polls + global tick).
    // Snapshot is single-flight + debounced tick inside buildPartnerStoreStatusSnapshot.
    const snapshot = await buildPartnerStoreStatusSnapshot(storeId, req.log);
    if (!snapshot) return reply.code(404).send({ error: "store_not_found" });
    return reply.send(snapshot);
  } catch (e) {
    req.log.error({ err: e, storeId }, "partner_status_snapshot_failed");
    return reply.code(500).send({ error: "partner_status_snapshot_failed" });
  }
});

// Internal SSOT: Partner Site / Dashboard proxy into the Fastify merchant wallet engine.
app.get<{
  Params: { storeId: string };
  Querystring: { lite?: string; reconcile?: string };
}>("/v1/internal/merchant/stores/:storeId/wallet", async (req, reply) => {
  const secret = process.env.BACKEND_SCHEDULE_TICK_SECRET;
  if (!secret || (req.headers["x-internal-secret"] as string) !== secret) {
    return reply.code(401).send({ error: "unauthorized" });
  }
  const storeId = Number((req.params as { storeId: string }).storeId);
  if (!Number.isInteger(storeId) || storeId < 1) {
    return reply.code(400).send({ error: "invalid_store_id" });
  }
  try {
    const { getWalletSummary } = await import("./lib/merchant-wallet-engine.js");
    const lite = req.query.lite === "1";
    const reconcile = req.query.reconcile === "1";
    const summary = await getWalletSummary(storeId, { lite, reconcile });
    return reply.send({ success: true, ...summary });
  } catch (e) {
    req.log.error({ err: e, storeId }, "internal_merchant_wallet_failed");
    return reply.code(500).send({ error: "wallet_failed" });
  }
});

app.post<{ Params: { storeId: string }; Body: { source?: string } }>(
  "/v1/internal/merchant/stores/:storeId/wallet/dues/create-payment-order",
  async (req, reply) => {
    const secret = process.env.BACKEND_SCHEDULE_TICK_SECRET;
    if (!secret || (req.headers["x-internal-secret"] as string) !== secret) {
      return reply.code(401).send({ error: "unauthorized" });
    }
    const storeId = Number((req.params as { storeId: string }).storeId);
    if (!Number.isInteger(storeId) || storeId < 1) {
      return reply.code(400).send({ error: "invalid_store_id" });
    }
    const source =
      (req.body as { source?: string } | undefined)?.source === "merchant_app"
        ? "merchant_app"
        : "partnersite";
    try {
      const { createMerchantOutstandingDuesPaymentOrder } = await import(
        "./lib/merchant-wallet-dues-payment.service.js"
      );
      const result = await createMerchantOutstandingDuesPaymentOrder({
        storeId,
        source,
      });
      if (!result.ok) {
        return reply.code(result.status).send({ success: false, ...result });
      }
      return reply.send({ success: true, ...result });
    } catch (e) {
      req.log.error({ err: e, storeId }, "internal_merchant_dues_create_failed");
      return reply.code(500).send({ success: false, error: "dues_create_failed" });
    }
  },
);

app.post<{
  Params: { storeId: string };
  Body: {
    razorpay_order_id?: string;
    razorpay_payment_id?: string;
    razorpay_signature?: string;
    source?: string;
  };
}>("/v1/internal/merchant/stores/:storeId/wallet/dues/verify-payment", async (req, reply) => {
  const secret = process.env.BACKEND_SCHEDULE_TICK_SECRET;
  if (!secret || (req.headers["x-internal-secret"] as string) !== secret) {
    return reply.code(401).send({ error: "unauthorized" });
  }
  const storeId = Number((req.params as { storeId: string }).storeId);
  if (!Number.isInteger(storeId) || storeId < 1) {
    return reply.code(400).send({ error: "invalid_store_id" });
  }
  const body = (req.body || {}) as {
    razorpay_order_id?: string;
    razorpay_payment_id?: string;
    razorpay_signature?: string;
    source?: string;
  };
  const razorpayOrderId = String(body.razorpay_order_id ?? "").trim();
  const razorpayPaymentId = String(body.razorpay_payment_id ?? "").trim();
  const razorpaySignature = String(body.razorpay_signature ?? "").trim();
  if (!razorpayOrderId || !razorpayPaymentId || !razorpaySignature) {
    return reply.code(400).send({ success: false, error: "payment_fields_required" });
  }
  const source = body.source === "merchant_app" ? "merchant_app" : "partnersite";
  try {
    const { verifyMerchantOutstandingDuesPayment } = await import(
      "./lib/merchant-wallet-dues-payment.service.js"
    );
    const result = await verifyMerchantOutstandingDuesPayment({
      storeId,
      razorpayOrderId,
      razorpayPaymentId,
      razorpaySignature,
      source,
    });
    if (!result.ok) {
      return reply.code(result.status).send({ success: false, error: result.error });
    }
    return reply.send({ success: true, ...result });
  } catch (e) {
    req.log.error({ err: e, storeId }, "internal_merchant_dues_verify_failed");
    return reply.code(500).send({ success: false, error: "dues_verify_failed" });
  }
});

app.post<{
  Params: { storeId: string };
  Body: { razorpay_order_id?: string; source?: string };
}>("/v1/internal/merchant/stores/:storeId/wallet/dues/settle-from-order", async (req, reply) => {
  const secret = process.env.BACKEND_SCHEDULE_TICK_SECRET;
  if (!secret || (req.headers["x-internal-secret"] as string) !== secret) {
    return reply.code(401).send({ error: "unauthorized" });
  }
  const storeId = Number((req.params as { storeId: string }).storeId);
  if (!Number.isInteger(storeId) || storeId < 1) {
    return reply.code(400).send({ error: "invalid_store_id" });
  }
  const body = (req.body || {}) as { razorpay_order_id?: string; source?: string };
  const razorpayOrderId = String(body.razorpay_order_id ?? "").trim();
  if (!razorpayOrderId) {
    return reply.code(400).send({ success: false, error: "razorpay_order_id required" });
  }
  const source = body.source === "merchant_app" ? "merchant_app" : "partnersite";
  try {
    const { settleMerchantOutstandingDuesFromOrder } = await import(
      "./lib/merchant-wallet-dues-payment.service.js"
    );
    const result = await settleMerchantOutstandingDuesFromOrder({
      storeId,
      razorpayOrderId,
      source,
    });
    if (!result.ok) {
      return reply
        .code("status" in result && typeof result.status === "number" ? result.status : 400)
        .send({ success: false, ...result });
    }
    return reply.send({ success: true, ...result });
  } catch (e) {
    req.log.error({ err: e, storeId }, "internal_merchant_dues_settle_failed");
    return reply.code(500).send({ success: false, error: "dues_settle_failed" });
  }
});

app.post<{
  Params: { storeId: string };
  Body: { amount?: number; bank_account_id?: number; source?: string; idempotency_key?: string };
}>("/v1/internal/merchant/stores/:storeId/payout-request", async (req, reply) => {
  const secret = process.env.BACKEND_SCHEDULE_TICK_SECRET;
  if (!secret || (req.headers["x-internal-secret"] as string) !== secret) {
    return reply.code(401).send({ error: "unauthorized" });
  }
  const storeId = Number((req.params as { storeId: string }).storeId);
  if (!Number.isInteger(storeId) || storeId < 1) {
    return reply.code(400).send({ error: "invalid_store_id" });
  }
  const body = (req.body || {}) as {
    amount?: number;
    bank_account_id?: number;
    source?: string;
    idempotency_key?: string;
  };
  const amount = Number(body.amount);
  const bankAccountId = Number(body.bank_account_id);
  if (!Number.isFinite(amount) || amount < 100) {
    return reply.code(400).send({ error: "amount must be >= 100" });
  }
  if (!Number.isFinite(bankAccountId) || bankAccountId < 1) {
    return reply.code(400).send({ error: "bank_account_id required" });
  }
  const source =
    body.source === "dashboard" || body.source === "merchant_app" ? body.source : "partnersite";
  try {
    const { createWithdrawalRequest } = await import("./lib/merchant-wallet-engine.js");
    const result = await createWithdrawalRequest(
      storeId,
      amount,
      bankAccountId,
      source,
      typeof body.idempotency_key === "string" ? body.idempotency_key : undefined,
    );
    return reply.code(201).send({ success: true, ...result });
  } catch (e) {
    const { isWalletFrozenError, walletFrozenHttpBody } = await import("./lib/wallet-freeze.js");
    if (isWalletFrozenError(e)) {
      return reply.code(403).send({ success: false, ...walletFrozenHttpBody(e) });
    }
    const msg = e instanceof Error ? e.message : "Withdrawal failed";
    const code = (e as { code?: string })?.code;
    return reply.code(400).send({ success: false, error: msg, ...(code ? { code } : {}) });
  }
});

app.post<{ Params: { payoutRequestId: string } }>(
  "/v1/internal/merchant/payout-requests/:payoutRequestId/withdrawal-completed-email",
  async (req, reply) => {
    const secret = process.env.BACKEND_SCHEDULE_TICK_SECRET;
    if (!secret || (req.headers["x-internal-secret"] as string) !== secret) {
      return reply.code(401).send({ error: "unauthorized" });
    }
    const payoutRequestId = Number((req.params as { payoutRequestId: string }).payoutRequestId);
    if (!Number.isInteger(payoutRequestId) || payoutRequestId < 1) {
      return reply.code(400).send({ error: "invalid_payout_request_id" });
    }
    try {
      const { notifyMerchantWithdrawalCompletedEmail } = await import(
        "./lib/merchant-withdrawal-request-email.js"
      );
      const result = await notifyMerchantWithdrawalCompletedEmail(payoutRequestId);
      if (result.skipped) {
        return reply.code(200).send({ success: true, skipped: true, reason: result.error ?? "skipped" });
      }
      if (!result.ok) {
        return reply.code(502).send({ success: false, error: result.error ?? "email_failed" });
      }
      return reply.send({ success: true });
    } catch (e) {
      req.log.error({ err: e, payoutRequestId }, "merchant_withdrawal_completed_email_failed");
      return reply.code(500).send({ error: "email_dispatch_failed" });
    }
  },
);

await app.register(authRoutes, { prefix: "/v1/auth" });
await app.register(riderRoutes, { prefix: "/v1/rider" });
await app.register(onboardingRoutes, { prefix: "/v1/onboarding" });
await app.register(storageRoutes, { prefix: "/v1/storage" });
await app.register(paymentRoutes, { prefix: "/v1/payment" });
await app.register(meRoutes, { prefix: "/v1/me" });
await app.register(meLegalConsentRoutes, { prefix: "/v1/me" });
await app.register(meWalletRoutes, { prefix: "/v1/me" });
await app.register(meAppHealthRoutes, { prefix: "/v1/me" });
await app.register(addressRoutes, { prefix: "/v1/me" });
await app.register(savedPlacesRoutes, { prefix: "/v1/me" });
const { addressShareMeRoutes, addressSharePublicRoutes } = await import(
  "./modules/addresses/address-share.routes.js"
);
await app.register(addressShareMeRoutes, { prefix: "/v1/me" });
await app.register(addressSharePublicRoutes, { prefix: "/v1/public" });
const { referralRoutes, referralPublicLandingRoutes } = await import(
  "./modules/referral/referral.routes.js"
);
await app.register(referralRoutes, { prefix: "/v1/referral" });
await app.register(referralPublicLandingRoutes, { prefix: "" });
const {
  renderAddressShareLandingPage,
  renderAddressShareLandingByToken,
  isLinkPreviewCrawler,
  buildAddressSharePlayStoreUrl,
} = await import("./modules/addresses/address-share-page.js");
const { sendAddressShareOgLogo } = await import("./modules/addresses/address-share-og-asset.js");

// Android App Links + iOS Universal Links. nginx on gatimitra.com proxies
// /.well-known/* and /address/share/* + /addr/* to this backend so the OS
// can verify the domain and open the Customer App directly.
const { buildAssetLinksJson, buildAppleAppSiteAssociation } = await import("./lib/assetlinks.js");
app.get("/.well-known/assetlinks.json", async (_req, reply) => {
  const payload = buildAssetLinksJson();
  if (!payload) {
    return reply
      .status(503)
      .type("text/plain")
      .send("assetlinks not configured (set ANDROID_APP_LINK_SHA256)");
  }
  return reply
    .type("application/json")
    .header("Cache-Control", "public, max-age=300")
    .send(payload);
});

app.get("/.well-known/apple-app-site-association", async (_req, reply) => {
  const payload = buildAppleAppSiteAssociation();
  if (!payload) {
    return reply.status(404).type("text/plain").send("AASA not configured");
  }
  return reply
    .type("application/json")
    .header("Cache-Control", "public, max-age=300")
    .send(payload);
});
app.get("/apple-app-site-association", async (_req, reply) => {
  const payload = buildAppleAppSiteAssociation();
  if (!payload) {
    return reply.status(404).type("text/plain").send("AASA not configured");
  }
  return reply
    .type("application/json")
    .header("Cache-Control", "public, max-age=300")
    .send(payload);
});

async function sendAddressShareHttp(
  reply: {
    redirect: (url: string, code?: number) => unknown;
    status: (n: number) => { send: (b: string) => unknown };
    type: (t: string) => { send: (b: string) => unknown };
  },
  html: string | null,
  token: string,
  userAgent: string | string[] | undefined
) {
  const ua = Array.isArray(userAgent) ? userAgent[0] : userAgent;
  if (!html) return reply.status(410).send("This link has expired or was already used.");
  if (isLinkPreviewCrawler(ua)) {
    return reply.type("text/html; charset=utf-8").send(html);
  }
  return reply.redirect(buildAddressSharePlayStoreUrl(token), 302);
}

app.get("/addr/og-logo.png", async (_req, reply) => sendAddressShareOgLogo(reply));
app.get<{ Params: { token: string } }>("/address/share/:token", async (req, reply) => {
  const token = String(req.params.token ?? "").trim();
  if (!token) return reply.status(400).send("Invalid link");
  const html = await renderAddressShareLandingByToken(token);
  return sendAddressShareHttp(reply, html, token, req.headers["user-agent"]);
});
app.get<{ Params: { shortCode: string }; Querystring: { id?: string } }>(
  "/addr/:shortCode",
  async (req, reply) => {
    const token = String(req.query.id ?? "").trim();
    const shortCode = String(req.params.shortCode ?? "").trim();
    if (!token || !shortCode) return reply.status(400).send("Invalid link");
    const html = await renderAddressShareLandingPage(shortCode, token);
    return sendAddressShareHttp(reply, html, token, req.headers["user-agent"]);
  }
);
await app.register(locationSearchRoutes, { prefix: "/v1/me" });
await app.register(supportRoutes, { prefix: "/v1/support" });
await app.register(customerSupportRoutes, { prefix: "/v1/customer-support" });
const { riderSupportRoutes } = await import("./modules/rider-support/rider-support.routes.js");
await app.register(riderSupportRoutes, { prefix: "/v1/rider-support" });
await app.register(merchantRoutes, { prefix: "/v1" });
await app.register(plansRoutes, { prefix: "/v1" });
await app.register(merchantPartnerRoutes, { prefix: "/v1" });
// KOT print engine API (503 unless KOT_PRINT_ENGINE=on).
await app.register(kotPrintRoutes, { prefix: "/v1" });
await app.register(commissionPartnerRoutes, { prefix: "/v1/merchant-partner" });
await app.register(etaRoutes, { prefix: "/v1/eta" });
await app.register(billingDebugRoutes, { prefix: "/v1/billing-debug" });
await app.register(merchantMenuRoutes, { prefix: "/v1" });
await app.register(merchantReportRoutes, { prefix: "/v1/merchants" });
await app.register(bookmarkRoutes, { prefix: "/v1/bookmarks" });
await app.register(hiddenStoresRoutes, { prefix: "/v1/hidden-stores" });
await app.register(vegModeRoutes, { prefix: "/v1/veg-mode" });
await app.register(billingModule, { prefix: "/v1/billing" });
await app.register(orderRoutes, { prefix: "/v1/orders" });
const { tripShareRoutes } = await import("./modules/trip-share/trip-share.routes.js");
await app.register(tripShareRoutes, { prefix: "/v1/orders" });
const { publicTrackingRoutes } = await import("./modules/trip-share/public-tracking.routes.js");
await app.register(publicTrackingRoutes, { prefix: "/v1/public" });
const { buildLiveTrackPageHtml } = await import("./modules/trip-share/live-track-page.js");
const { liveTrackPageRouteConfig } = await import("./modules/trip-share/live-track-route-config.js");
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const liveTrackRouteOpts = { config: liveTrackPageRouteConfig() } as any;
app.get<{ Params: { token: string } }>("/trip/:token", liveTrackRouteOpts, async (req, reply) => {
  reply.type("text/html; charset=utf-8").send(buildLiveTrackPageHtml(req.params.token));
});
app.get<{ Params: { token: string } }>("/live-trip/:token", liveTrackRouteOpts, async (req, reply) => {
  reply.type("text/html; charset=utf-8").send(buildLiveTrackPageHtml(req.params.token));
});
const { sendLiveTrackMapbike } = await import("./modules/trip-share/live-track-map-assets.js");
app.get("/trip/assets/mapbike.png", liveTrackRouteOpts, async (_req, reply) => sendLiveTrackMapbike(reply));
await app.register(rideRoutes, { prefix: "/v1/rides" });
await app.register((await import("./modules/parcel/parcel.routes.js")).parcelRoutes, {
  prefix: "/v1/parcel",
});
await app.register(distanceModule, { prefix: "/v1/distance" });
const { weatherRoutes } = await import("./modules/weather/weather.routes.js");
await app.register(weatherRoutes, { prefix: "/v1/weather" });
const { appAssetsRoutes } = await import("./modules/app-assets/app-assets.routes.js");
await app.register(appAssetsRoutes, { prefix: "/v1/app-assets" });
const { learningCentreRoutes } = await import("./modules/learning-centre/learning-centre.routes.js");
await app.register(learningCentreRoutes, { prefix: "/v1/learning-centre" });
const { homeAdsRoutes } = await import("./modules/home-ads/home-ads.routes.js");
await app.register(homeAdsRoutes, { prefix: "/v1/home-ads" });
// distanceRoutes kept exported for other test harnesses; register is via distanceModule above.
void distanceRoutes;
await app.register((await import("./modules/rider-payout/riderPayout.routes.js")).riderPayoutRoutes, { prefix: "/v1/rider-payout" });
await app.register(geoRoutes, { prefix: "/v1" });
await app.register(preventServicesRoutes, { prefix: "/v1" });
await app.register(deliveryRateCardModule, { prefix: "/v1/delivery-fee" });
await app.register(pushRoutes, { prefix: "/v1/push" });
await app.register(notificationRoutes);
await app.register(notificationInternalRoutes, { prefix: "/v1/internal" });

// Verification — Cashfree Secure ID auto/manual/hybrid.
//   - verificationAdminRoutes → /v1/verification/*  (admin submit + history)
//   - Two webhook receivers on /api/webhooks/cashfree/{header,body}-signed
//     to match Cashfree's two coexisting signature schemes (see Phase 2 spec).
await app.register(verificationAdminRoutes);
await app.register(cashfreeHeaderWebhookRoutes, { prefix: "/api" });
await app.register(cashfreeBodySignedWebhookRoutes, { prefix: "/api" });

// Admin-only refund + revoke for merchant subscription payments.
// Handles wallet-paid (instant credit + revoke) and Razorpay-paid (initiate
// refund via API + eager revoke; refund.processed webhook confirms).
const { merchantSubscriptionAdminRoutes } = await import(
  "./modules/merchant-partner/merchant-subscription.admin.routes.js"
);
await app.register(merchantSubscriptionAdminRoutes, {
  prefix: "/v1/admin/merchant-subscriptions",
});

// Ride Wallet & Settlement config — Super Admin controls the per-service
// negative threshold, global block threshold, cash settlement toggle, and
// auto-unblock behaviour without needing a deploy.
const { rideWalletConfigAdminRoutes } = await import(
  "./modules/rides/settlement/rideWalletConfig.admin.routes.js"
);
await app.register(rideWalletConfigAdminRoutes, {
  prefix: "/v1/admin/ride-wallet-config",
});

// Store-ranking policy (store_ranking_config) — Super Admin tunes food discovery
// ranking weights/caps/windows, enables per profile, and previews a location. Same
// internal-secret / admin-role gate as ride-wallet-config.
const { storeRankingAdminRoutes } = await import(
  "./modules/store-ranking/store-ranking.admin.routes.js"
);
await app.register(storeRankingAdminRoutes, {
  prefix: "/v1/admin/store-ranking",
});

// Ride Settlement Reports — Super Admin read-only aggregates over
// ride_settlements (revenue, cash vs online, wallet recovery, negative wallet
// watchlist). Phase 4 hardening of the Ride Billing Architecture.
const { rideSettlementReportsRoutes } = await import(
  "./modules/rides/settlement/rideSettlement.reports.routes.js"
);
await app.register(rideSettlementReportsRoutes, {
  prefix: "/v1/admin/ride-settlement-reports",
});

// Real-time tracking + geo-scoping engine config — Super Admin tunables
// (interval, geofence radii, geo-engine thresholds, rule toggles). Read live by
// the ingestion/enforcement path so changes apply without a deploy.
const { trackingConfigAdminRoutes } = await import(
  "./modules/tracking/tracking-config.admin.routes.js"
);
await app.register(trackingConfigAdminRoutes, {
  prefix: "/v1/admin/tracking-config",
});

// Control Dashboard — tracking timeline (per order) + geo-engine violations
// review queue (open → reviewed / penalized / dismissed).
const { trackingAdminRoutes } = await import(
  "./modules/tracking/tracking.admin.routes.js"
);
await app.register(trackingAdminRoutes, { prefix: "/v1/admin/tracking" });

// Control Dashboard — Hot Zone Engine config editor + live zone inspector.
const { hotZoneAdminRoutes } = await import(
  "./modules/rider/hot-zone.admin.routes.js"
);
await app.register(hotZoneAdminRoutes, { prefix: "/v1/admin/hot-zones" });

await app.register(offersRoutes, { prefix: "/v1/offers" });
const { pricingRoutes } = await import("./modules/pricing/pricing.routes.js");
await app.register(pricingRoutes, { prefix: "/v1/pricing" });
const { riderEligibilityRoutes } = await import(
  "./modules/rider-eligibility/riderEligibility.routes.js"
);
await app.register(riderEligibilityRoutes, { prefix: "/v1/rider-eligibility" });
await app.register(customerSubscriptionModule, { prefix: "/v1" });

// Internal routes for in-cluster workers (payment-worker etc). Guarded by
// the shared INTERNAL_API_TOKEN header. Not exposed to the public internet.
const { paymentInternalRoutes } = await import("./modules/payment/payment.internal.routes.js");
await app.register(paymentInternalRoutes, { prefix: "/v1/internal" });
const { financialRulesInternalRoutes } = await import(
  "./modules/financial-rules/financial-rules.internal.routes.js"
);
await app.register(financialRulesInternalRoutes, { prefix: "/v1/internal" });
const { ordersInternalRoutes } = await import("./modules/orders/orders.internal.routes.js");
await app.register(ordersInternalRoutes, { prefix: "/v1/internal" });
const { orderCxNotificationAdminRoutes } = await import(
  "./modules/orders/order-cx-notification.admin.routes.js"
);
await app.register(orderCxNotificationAdminRoutes, { prefix: "/v1/admin/orders" });
const { offersInternalRoutes } = await import("./modules/pricing/offers.internal.routes.js");
await app.register(offersInternalRoutes, { prefix: "/v1/internal" });
const { weatherInternalRoutes } = await import("./modules/weather/weather.routes.js");
await app.register(weatherInternalRoutes, { prefix: "/v1/internal" });

app.post<{ Body: { party?: string; action?: string; riderId?: number; storeId?: number; reason?: string | null } }>(
  "/v1/internal/wallet-freeze-notify",
  async (req, reply) => {
    const secret = process.env.BACKEND_SCHEDULE_TICK_SECRET;
    if (!secret || (req.headers["x-internal-secret"] as string) !== secret) {
      return reply.code(401).send({ error: "unauthorized" });
    }
    const body = (req.body ?? {}) as {
      party?: string;
      action?: string;
      riderId?: number;
      storeId?: number;
      reason?: string | null;
    };
    const party = body.party === "merchant" ? "merchant" : body.party === "rider" ? "rider" : null;
    const action = body.action === "unfreeze" ? "unfreeze" : body.action === "freeze" ? "freeze" : null;
    if (!party || !action) {
      return reply.code(400).send({ error: "party and action required" });
    }
    try {
      const { notifyWalletFreezeChange } = await import("./lib/notify-wallet-freeze.js");
      await notifyWalletFreezeChange({
        party,
        action,
        riderId: Number(body.riderId) || undefined,
        storeId: Number(body.storeId) || undefined,
        reason: typeof body.reason === "string" ? body.reason : null,
      });
      return reply.send({ ok: true });
    } catch (e) {
      req.log.error({ err: e }, "wallet_freeze_notify_failed");
      return reply.code(500).send({ error: "notify_failed" });
    }
  },
);

app.post<{
  Body: {
    type?: string;
    riderId?: number;
    newState?: string;
    amount?: number;
    reason?: string | null;
    orderId?: number | string | null;
    penaltyId?: number | string | null;
    paymentMethodId?: number | string | null;
  };
}>(
  "/v1/internal/rider-account-notify",
  async (req, reply) => {
    const secret = process.env.BACKEND_SCHEDULE_TICK_SECRET;
    if (!secret || (req.headers["x-internal-secret"] as string) !== secret) {
      return reply.code(401).send({ error: "unauthorized" });
    }
    const body = (req.body ?? {}) as {
      type?: string;
      riderId?: number;
      newState?: string;
      amount?: number;
      reason?: string | null;
      orderId?: number | string | null;
      penaltyId?: number | string | null;
      paymentMethodId?: number | string | null;
    };
    const riderId = Number(body.riderId);
    if (!Number.isInteger(riderId) || riderId < 1) {
      return reply.code(400).send({ error: "riderId required" });
    }
    try {
      const {
        notifyRiderAccountStateChange,
        notifyRiderPenaltyApplied,
        notifyRiderBankRejected,
        notifyRiderBankApproved,
      } = await import("./lib/notify-rider-account.js");
      if (body.type === "penalty") {
        await notifyRiderPenaltyApplied({
          riderId,
          amount: Number(body.amount) || 0,
          reason: typeof body.reason === "string" ? body.reason : null,
          orderId: body.orderId ?? null,
          penaltyId: body.penaltyId ?? null,
        });
        return reply.send({ ok: true });
      }
      if (body.type === "account_state") {
        const newState =
          body.newState === "REACTIVATED" || body.newState === "SUSPENDED"
            ? body.newState
            : "BLACKLISTED";
        await notifyRiderAccountStateChange({
          riderId,
          newState,
          reason: typeof body.reason === "string" ? body.reason : null,
        });
        return reply.send({ ok: true });
      }
      if (body.type === "bank_rejected") {
        const reason = typeof body.reason === "string" ? body.reason.trim() : "";
        if (reason.length < 3) {
          return reply.code(400).send({ error: "reason required" });
        }
        await notifyRiderBankRejected({
          riderId,
          reason,
          paymentMethodId: body.paymentMethodId ?? null,
        });
        return reply.send({ ok: true });
      }
      if (body.type === "bank_approved") {
        await notifyRiderBankApproved({
          riderId,
          paymentMethodId: body.paymentMethodId ?? null,
        });
        return reply.send({ ok: true });
      }
      return reply.code(400).send({
        error: "type must be penalty, account_state, bank_rejected, or bank_approved",
      });
    } catch (e) {
      req.log.error({ err: e }, "rider_account_notify_failed");
      return reply.code(500).send({ error: "notify_failed" });
    }
  },
);

app.post<{ Body: { storeId?: number; action?: string; reason?: string | null } }>(
  "/v1/internal/store-delist-notify",
  async (req, reply) => {
    const secret = process.env.BACKEND_SCHEDULE_TICK_SECRET;
    if (!secret || (req.headers["x-internal-secret"] as string) !== secret) {
      return reply.code(401).send({ error: "unauthorized" });
    }
    const body = (req.body ?? {}) as {
      storeId?: number;
      action?: string;
      reason?: string | null;
    };
    const action = body.action === "relist" ? "relist" : body.action === "delist" ? "delist" : null;
    const storeId = Number(body.storeId);
    if (!action || !Number.isInteger(storeId) || storeId < 1) {
      return reply.code(400).send({ error: "storeId and action required" });
    }
    try {
      const { notifyStoreDelistChange } = await import("./lib/notify-store-delist.js");
      await notifyStoreDelistChange({
        storeId,
        action,
        reason: typeof body.reason === "string" ? body.reason : null,
      });
      return reply.send({ ok: true });
    } catch (e) {
      req.log.error({ err: e }, "store_delist_notify_failed");
      return reply.code(500).send({ error: "notify_failed" });
    }
  },
);

app.post<{ Params: { riderId: string } }>(
  "/v1/internal/riders/:riderId/vehicle-verified-notify",
  async (req, reply) => {
    const secret = process.env.BACKEND_SCHEDULE_TICK_SECRET;
    if (!secret || (req.headers["x-internal-secret"] as string) !== secret) {
      return reply.code(401).send({ error: "unauthorized" });
    }
    const riderId = Number((req.params as { riderId: string }).riderId);
    if (!Number.isInteger(riderId) || riderId < 1) {
      return reply.code(400).send({ error: "invalid_rider_id" });
    }
    try {
      const { notifyRiderVehicleVerified } = await import("./lib/notify-rider-vehicle-verified.js");
      await notifyRiderVehicleVerified(riderId);
      return reply.send({ ok: true });
    } catch (e) {
      req.log.error({ err: e, riderId }, "vehicle_verified_notify_failed");
      return reply.code(500).send({ error: "notify_failed" });
    }
  },
);
const { registerFinancialRulesRoutes } = await import("./modules/financial-rules/financial-rules.routes.js");
await registerFinancialRulesRoutes(app);

// Mints short-lived JWTs the client trades for a websocket connection.
const { wsTicketRoutes } = await import("./modules/auth/ws-ticket.routes.js");
await app.register(wsTicketRoutes, { prefix: "/v1" });

/**
 * Prometheus scrape endpoint. Unprotected by JWT — relies on infra-level
 * allowlist (Stage 5 nginx rule) so only the monitoring stack can reach it.
 * The counters are populated by `incrCounter()` calls throughout the
 * codebase (e.g. tick outcomes below, push enqueue helper).
 */
app.get("/metrics", async (_req, reply) => {
  reply.header("content-type", "text/plain; version=0.0.4");
  return renderPrometheus();
});

/**
 * Redis observability: key FAMILIES only (first key segment), never full keys,
 * so label cardinality stays small.
 */
setRedisObserver({
  command: ({ op, outcome }) =>
    incrCounter("redis_commands_total", "Redis commands by operation and outcome", 1, { op, outcome }),
  cache: ({ family, result }) =>
    incrCounter("redis_cache_requests_total", "Cache lookups by key family and result", 1, { family, result }),
  lock: ({ family, outcome }) =>
    incrCounter("redis_lock_acquire_total", "Lock acquisitions by key family and outcome", 1, { family, outcome }),
  breaker: ({ to }) =>
    incrCounter("redis_breaker_transitions_total", "Redis circuit breaker state changes", 1, { to }),
  published: ({ family, ok }) =>
    incrCounter("redis_pubsub_published_total", "Pub/Sub publishes by channel family", 1, { family, ok: String(ok) }),
});

/**
 * Ticks that may run under the in-process mutex while Redis is unavailable
 * (REDIS_LOCK_FALLBACK=local, the default). Only idempotent work that tolerates
 * a rare duplicate run during a rolling deploy opts in: store schedule
 * evaluation, ranking metrics refresh, prevent-services expiry and rider
 * location housekeeping. Money and dispatch ticks keep skipping while Redis is
 * down (their correctness relies on the cross-instance lock).
 */
const LOCAL_FALLBACK = { fallback: "local" } as const;
// Money and dispatch ticks: never run without Redis, in any mode — even a
// mis-set REDIS_OPTIONAL=true cannot make every instance run them at once.
const NO_LOCAL_FALLBACK = { fallback: "skip" } as const;

// Count every HTTP request by route + status. Lightweight, no histograms.
app.addHook("onResponse", async (req, reply) => {
  const route = req.routeOptions?.url ?? "unknown";
  incrCounter(
    "http_requests_total",
    "Total HTTP requests by route + status",
    1,
    { route, status: String(reply.statusCode) },
  );
});

let storeScheduleInterval: ReturnType<typeof setInterval> | null = null;
let pendingPaymentReconcilerInterval: ReturnType<typeof setInterval> | null = null;
let orderAcceptanceTimeoutInterval: ReturnType<typeof setInterval> | null = null;
let orderAutoAcceptInterval: ReturnType<typeof setInterval> | null = null;
let kotPrintSweepInterval: ReturnType<typeof setInterval> | null = null;
let rideSearchTimeoutInterval: ReturnType<typeof setInterval> | null = null;
let parcelSearchTimeoutInterval: ReturnType<typeof setInterval> | null = null;
let orderDispatchWaveInterval: ReturnType<typeof setInterval> | null = null;
let competitorSnapshotsInterval: ReturnType<typeof setInterval> | null = null;
let etaLiveTickInterval: ReturnType<typeof setInterval> | null = null;
let subscriptionRenewalInterval: ReturnType<typeof setInterval> | null = null;
let merchantSubscriptionRenewalInterval: ReturnType<typeof setInterval> | null = null;
let riderLocationMaintenanceInterval: ReturnType<typeof setInterval> | null = null;
let riderTrackingWatchdogInterval: ReturnType<typeof setInterval> | null = null;
let rankingMetricsInterval: ReturnType<typeof setInterval> | null = null;
let orderSideEffectsReconcileInterval: ReturnType<typeof setInterval> | null = null;
let cancellationAutoBlockReconcileInterval: ReturnType<typeof setInterval> | null = null;
let shuttingDown = false;
let inFlightRequests = 0;

/**
 * In-flight request tracking. Combined with the SIGTERM handler below this
 * lets a deploying replica wait until the last paid-but-not-finalized
 * checkout completes before exiting, instead of orphaning the call.
 *
 * `?` on app.addHook keeps this safe even if Fastify lifecycle changes.
 */
app.addHook("onRequest", async (_req, reply) => {
  if (shuttingDown) {
    reply.header("connection", "close");
    return reply.code(503).send({ ok: false, error: "shutting_down" });
  }
  inFlightRequests++;
});
app.addHook("onResponse", async () => {
  inFlightRequests = Math.max(0, inFlightRequests - 1);
});

/**
 * Graceful shutdown:
 *   1. Set the "draining" flag → new requests get 503 immediately.
 *   2. Stop scheduling new tick iterations (clearInterval).
 *   3. Wait for in-flight requests to drain (cap 20 s) so checkout finishes.
 *   4. Close Fastify, then Redis. DB pool closes through Fastify hooks.
 *   5. Exit 0.
 */
const SHUTDOWN_DRAIN_TIMEOUT_MS = 20_000;
const gracefulShutdown = async (signal: string) => {
  if (shuttingDown) return;
  shuttingDown = true;
  app.log.info({ signal }, "Received shutdown signal, draining…");

  if (storeScheduleInterval) { clearInterval(storeScheduleInterval); storeScheduleInterval = null; }
  if (pendingPaymentReconcilerInterval) { clearInterval(pendingPaymentReconcilerInterval); pendingPaymentReconcilerInterval = null; }
  if (orderAcceptanceTimeoutInterval) { clearInterval(orderAcceptanceTimeoutInterval); orderAcceptanceTimeoutInterval = null; }
  if (orderAutoAcceptInterval) { clearInterval(orderAutoAcceptInterval); orderAutoAcceptInterval = null; }
  if (kotPrintSweepInterval) { clearInterval(kotPrintSweepInterval); kotPrintSweepInterval = null; }
  if (rideSearchTimeoutInterval) { clearInterval(rideSearchTimeoutInterval); rideSearchTimeoutInterval = null; }
  if (parcelSearchTimeoutInterval) { clearInterval(parcelSearchTimeoutInterval); parcelSearchTimeoutInterval = null; }
  if (orderDispatchWaveInterval) { clearInterval(orderDispatchWaveInterval); orderDispatchWaveInterval = null; }
  if (competitorSnapshotsInterval) { clearInterval(competitorSnapshotsInterval); competitorSnapshotsInterval = null; }
  if (etaLiveTickInterval) { clearInterval(etaLiveTickInterval); etaLiveTickInterval = null; }
  if (subscriptionRenewalInterval) { clearInterval(subscriptionRenewalInterval); subscriptionRenewalInterval = null; }
  if (merchantSubscriptionRenewalInterval) { clearInterval(merchantSubscriptionRenewalInterval); merchantSubscriptionRenewalInterval = null; }
  if (riderLocationMaintenanceInterval) { clearInterval(riderLocationMaintenanceInterval); riderLocationMaintenanceInterval = null; }
  if (riderTrackingWatchdogInterval) { clearInterval(riderTrackingWatchdogInterval); riderTrackingWatchdogInterval = null; }
  if (rankingMetricsInterval) { clearInterval(rankingMetricsInterval); rankingMetricsInterval = null; }
  if (orderSideEffectsReconcileInterval) { clearInterval(orderSideEffectsReconcileInterval); orderSideEffectsReconcileInterval = null; }
  if (cancellationAutoBlockReconcileInterval) { clearInterval(cancellationAutoBlockReconcileInterval); cancellationAutoBlockReconcileInterval = null; }

  const drainStart = Date.now();
  while (inFlightRequests > 0 && Date.now() - drainStart < SHUTDOWN_DRAIN_TIMEOUT_MS) {
    app.log.info({ inFlight: inFlightRequests }, "waiting for in-flight requests");
    await new Promise((r) => setTimeout(r, 250));
  }
  if (inFlightRequests > 0) {
    app.log.warn({ inFlight: inFlightRequests }, "drain timeout — closing anyway");
  }

  try {
    await app.close();
    await closeRedis();
    app.log.info("Server closed successfully");
    process.exit(0);
  } catch (error) {
    app.log.error({ error }, "Error during shutdown");
    process.exit(1);
  }
};

process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));
process.on("SIGINT", () => gracefulShutdown("SIGINT"));

// Handle uncaught errors
process.on("uncaughtException", (error) => {
  // Use `err` key so pino prints stack/message reliably.
  app.log.error({ err: error as any }, "Uncaught exception");
  gracefulShutdown("uncaughtException");
});

process.on("unhandledRejection", (reason) => {
  if (
    isTransientDbError(reason) ||
    isDbConnectionError(reason) ||
    hasTransientDbCause(reason)
  ) {
    app.log.warn(rejectionFields(reason), "Transient DB rejection (ignored)");
    // Do not resetDbPool() here — postgres.js idle cleanup rejects must not
    // tear down sockets still used by in-flight API requests.
    return;
  }
  // A background promise failing must not take the API down. Log the real
  // error (Error fields are not enumerable, so `{ reason }` printed `{}`).
  app.log.error(rejectionFields(reason), "Unhandled rejection");
});

try {
  await app.listen({ port: env.PORT, host: "0.0.0.0" });
  app.log.info({ port: env.PORT, env: env.NODE_ENV }, "Server started successfully");

  /**
   * Background ticks — disabled entirely when DISABLE_BACKGROUND_JOBS=true (local dev).
   * In production, store schedule + order timeouts + dispatch must run without apps open.
   * Redis locks prevent duplicate runs across replicas.
   */
  if (env.DISABLE_BACKGROUND_JOBS) {
    app.log.warn(
      "All background ticks disabled via DISABLE_BACKGROUND_JOBS (reduces local DB pool load). Referral queue + domain notification handlers still run.",
    );
  } else {
  const scheduleIntervalMs = 30_000;
  const runScheduleTickLocked = () =>
    withLock("tick:store-schedule", 40_000, () => runStoreScheduleTick(app.log), LOCAL_FALLBACK)
      .then((result) => {
        incrCounter(
          "tick_runs_total",
          "Polling tick outcomes by lock state",
          1,
          { tick: "store_schedule", outcome: result === null ? "skipped" : "ran" },
        );
      })
      .catch((err) => app.log.error({ err }, "store_schedule_tick"));
    // Prefer slightly staggered first runs so a cold pooler isn't hit by every tick at t=0.
    void runScheduleTickLocked();
    storeScheduleInterval = setInterval(() => { void runScheduleTickLocked(); }, scheduleIntervalMs);
    app.log.info({ intervalSeconds: 30 }, "store schedule tick started (auto open/close from operating hours)");

  // Notification scheduled-campaign poller — picks up due scheduled campaigns
  // (status='scheduled' AND scheduled_at <= now()) and dispatches them via
  // NotificationService. Redis lock ensures only one backend replica polls.
  void startScheduledPoller().catch((err) => app.log.error({ err }, "notification_scheduled_poller_start_failed"));
  app.log.info("notification scheduled poller started");

  void startNotificationRetryPoller().catch((err) =>
    app.log.error({ err }, "notification_retry_poller_start_failed"),
  );
  app.log.info("notification retry poller started");

  void startReminderPoller().catch((err) =>
    app.log.error({ err }, "notification_reminder_poller_start_failed"),
  );
  app.log.info("notification reminder poller started");

  // Hot-zone reconciler — computes city-wide demand/supply pressure into
  // rider_hot_zone_state; the per-rider read filters that within the rider's
  // visibility radius. Redis-locked so only one replica reconciles.
  void startHotZoneReconciler().catch((err) =>
    app.log.error({ err }, "hot_zone_reconciler_start_failed"),
  );
  app.log.info("hot zone reconciler started");

  // Online-QR ride payment reconciler — safety net that finalizes rides whose
  // `qr_code.credited` webhook was missed/mis-configured, so the ride auto-completes
  // even without the webhook. No-op (does not spin) in dummy mode / without real keys.
  void startRideOnlineQrReconciler().catch((err) =>
    app.log.error({ err }, "ride_online_qr_reconciler_start_failed"),
  );

  // Parcel settlement reconciler — re-runs the idempotent delivery settlement for
  // delivered, paid parcels that have no settlement row (the inline call is
  // fire-and-forget, so a failure there would otherwise leave the rider unsettled).
  void startParcelSettlementReconciler().catch((err) =>
    app.log.error({ err }, "parcel_settlement_reconciler_start_failed"),
  );

  // Rider earning reconciler — re-runs the idempotent delivery credit for delivered
  // food orders with no earning line in the ledger, and records why when it cannot
  // post (no pay rule, order already paid by hand). Never credits a manually paid order.
  void startRiderEarningReconciler().catch((err) =>
    app.log.error({ err }, "rider_earning_reconciler_start_failed"),
  );

  // Verification background workers — R2 mirror + retry queue.
  // Skip locked; running multiple backend replicas is safe.
  const verificationTickMs = 60_000; // 1 min — small enough for the 24h S3 URL expiry pressure
  setInterval(async () => {
    try {
      const { runR2MirrorTick } = await import("./modules/verification/workers/r2-mirror.js");
      const r = await runR2MirrorTick(app.log, 20);
      if (r.scanned > 0) app.log.info(r, "verification_r2_mirror_tick");
    } catch (e) {
      app.log.warn({ err: (e as Error).message }, "verification_r2_mirror_tick_error");
    }
    try {
      const { runRetryQueueTick } = await import("./modules/verification/workers/retry-queue.js");
      const r = await runRetryQueueTick(app.log, 10);
      if (r.scanned > 0) app.log.info(r, "verification_retry_tick");
    } catch (e) {
      app.log.warn({ err: (e as Error).message }, "verification_retry_tick_error");
    }
  }, verificationTickMs);
  app.log.info({ intervalMs: verificationTickMs }, "verification workers started");

  // Store-ranking metrics refresh — recomputes merchant_ranking_metrics from orders/ratings in
  // one aggregation pass (Phase A). Windowed aggregates don't need to be real-time, so every
  // 15 min is plenty; Redis-locked so only one replica runs. Feeds the (dark) ranking engine.
  const rankingMetricsIntervalMs = 15 * 60_000;
  const runRankingMetricsLocked = () =>
    withLock("tick:ranking-metrics", 5 * 60_000, () => runMerchantRankingMetricsRefresh(), LOCAL_FALLBACK)
      .then((result) => {
        incrCounter(
          "tick_runs_total",
          "Polling tick outcomes by lock state",
          1,
          { tick: "ranking_metrics", outcome: result === null ? "skipped" : "ran" },
        );
        if (result) app.log.info({ storesUpserted: result.storesUpserted }, "ranking_metrics_refresh");
      })
      .catch((err) => app.log.error({ err }, "ranking_metrics_refresh_tick"));
  void runRankingMetricsLocked();
  rankingMetricsInterval = setInterval(() => { void runRankingMetricsLocked(); }, rankingMetricsIntervalMs);
  app.log.info({ intervalMinutes: 15 }, "store-ranking metrics refresh started");

  // GAP 1 — order side-effects reconciler. The happy path fires merchant new-order alert + rider
  // dispatch start inline at placement; this Redis-locked backstop heals the rare case where that
  // inline fire-and-forget was lost (crash / blip / throw), so a placed food order can never be
  // silently missed. Both healed effects are idempotent; it never touches the placement transaction.
  const orderSideEffectsReconcileIntervalMs = 30_000;
  const runOrderSideEffectsReconcileLocked = () =>
    withLock("tick:order-side-effects-reconcile", 25_000, () => runOrderSideEffectsReconcile(50))
      .then((result) => {
        incrCounter(
          "tick_runs_total",
          "Polling tick outcomes by lock state",
          1,
          { tick: "order_side_effects_reconcile", outcome: result === null ? "skipped" : "ran" },
        );
        if (result && (result.dispatchStarted > 0 || result.merchantNotified > 0)) {
          app.log.warn(result, "order_side_effects_reconcile_healed");
        }
      })
      .catch((err) => app.log.error({ err }, "order_side_effects_reconcile_tick"));
  void runOrderSideEffectsReconcileLocked();
  orderSideEffectsReconcileInterval = setInterval(
    () => { void runOrderSideEffectsReconcileLocked(); },
    orderSideEffectsReconcileIntervalMs
  );
  app.log.info({ intervalSeconds: 30 }, "order side-effects reconciler started");

  // Cancellation-rate auto-block reconciler — safety net + config-change catch-up. The
  // immediate post-cancel hook applies blocks in real time; this releases riders after an
  // admin raises the threshold and catches any rider-fault cancel that skipped the hook.
  const cancellationAutoBlockReconcileIntervalMs = 60_000;
  const runCancellationAutoBlockReconcileLocked = () =>
    withLock("tick:cancellation-auto-block-reconcile", 55_000, () =>
      runCancellationAutoBlockReconcile()
    )
      .then((result) => {
        incrCounter(
          "tick_runs_total",
          "Polling tick outcomes by lock state",
          1,
          { tick: "cancellation_auto_block_reconcile", outcome: result === null ? "skipped" : "ran" },
        );
        if (result && (result.blocked > 0 || result.unblocked > 0)) {
          app.log.warn(result, "cancellation_auto_block_reconcile_applied");
        }
      })
      .catch((err) => app.log.error({ err }, "cancellation_auto_block_reconcile_tick"));
  void runCancellationAutoBlockReconcileLocked();
  cancellationAutoBlockReconcileInterval = setInterval(
    () => { void runCancellationAutoBlockReconcileLocked(); },
    cancellationAutoBlockReconcileIntervalMs
  );
  app.log.info({ intervalSeconds: 60 }, "cancellation auto-block reconciler started");

  const orderAcceptanceIntervalMs = 10_000;
  const runAcceptanceTickLocked = () =>
    withLock("tick:acceptance-timeout", 25_000, () => runOrderAcceptanceTimeoutTick(app.log))
      .then((result) => {
        incrCounter(
          "tick_runs_total",
          "Polling tick outcomes by lock state",
          1,
          { tick: "acceptance_timeout", outcome: result === null ? "skipped" : "ran" },
        );
      })
      .catch((err) => app.log.error({ err }, "order_acceptance_timeout_tick"));
  await runAcceptanceTickLocked();
  orderAcceptanceTimeoutInterval = setInterval(() => { void runAcceptanceTickLocked(); }, orderAcceptanceIntervalMs);
  app.log.info({ intervalSeconds: 10 }, "order acceptance timeout tick started (auto-cancel + server auto-accept)");

  // Order auto-accept tick — every 10 s; lock TTL 20 s.
  // Added in MRC merge: server-side auto-accept of new orders when the
  // merchant has enabled auto-accept on store_operations.
  const orderAutoAcceptIntervalMs = 10_000;
  const runAutoAcceptTickLocked = () =>
    withLock("tick:order-auto-accept", 20_000, () => runOrderAutoAcceptTick(app.log))
      .then((result) => {
        incrCounter(
          "tick_runs_total",
          "Polling tick outcomes by lock state",
          1,
          { tick: "order_auto_accept", outcome: result === null ? "skipped" : "ran" },
        );
      })
      .catch((err) => app.log.error({ err }, "order_auto_accept_tick"));
  // Stagger first fire so cold-start ticks don't stampede the pooler together.
  setTimeout(() => { void runAutoAcceptTickLocked(); }, 1_500);
  orderAutoAcceptInterval = setInterval(() => { void runAutoAcceptTickLocked(); }, orderAutoAcceptIntervalMs);
  app.log.info({ intervalMs: orderAutoAcceptIntervalMs }, "order auto-accept tick started");

  // KOT print sweep — routes print jobs, expires leases, cancels unsent jobs of ended orders and
  // repairs missed acceptances. Only with KOT_PRINT_ENGINE=on; every 5 s, lock TTL 15 s.
  if (isKotPrintEngineEnabled()) {
    const kotSweepIntervalMs = 5_000;
    const runKotSweepLocked = () =>
      withLock("tick:kot-print-sweep", 15_000, async () => {
        const [{ runKotSweep }, { getSql }] = await Promise.all([
          import("./modules/kot-print/kot-print.service.js"),
          import("./db/client.js"),
        ]);
        const r = await runKotSweep(getSql());
        if (r.reconciled || r.cancelled || r.leaseReleased || r.leaseUnknown) app.log.info({ kotSweep: r }, "kot print sweep");
        return r;
      })
        .then((result) => {
          incrCounter("tick_runs_total", "Polling tick outcomes by lock state", 1, {
            tick: "kot_print_sweep",
            outcome: result === null ? "skipped" : "ran",
          });
        })
        .catch((err) => app.log.error({ err }, "kot_print_sweep_tick"));
    setTimeout(() => { void runKotSweepLocked(); }, 4_000);
    kotPrintSweepInterval = setInterval(() => { void runKotSweepLocked(); }, kotSweepIntervalMs);
    app.log.info({ intervalMs: kotSweepIntervalMs }, "kot print sweep tick started");
  }

  const rideSearchTimeoutIntervalMs = 15_000;
  const runRideSearchTickLocked = () =>
    withLock("tick:ride-search-timeout", 25_000, () => runRideSearchTimeoutTick(app.log))
      .then((result) => {
        incrCounter(
          "tick_runs_total",
          "Polling tick outcomes by lock state",
          1,
          { tick: "ride_search_timeout", outcome: result === null ? "skipped" : "ran" },
        );
      })
      .catch((err) => app.log.error({ err }, "ride_search_timeout_tick"));
  setTimeout(() => { void runRideSearchTickLocked(); }, 3_000);
  rideSearchTimeoutInterval = setInterval(() => { void runRideSearchTickLocked(); }, rideSearchTimeoutIntervalMs);

  const parcelSearchTimeoutIntervalMs = 15_000;
  const runParcelSearchTickLocked = () =>
    withLock("tick:parcel-search-timeout", 25_000, () => runParcelSearchTimeoutTick(app.log))
      .then((result) => {
        incrCounter(
          "tick_runs_total",
          "Polling tick outcomes by lock state",
          1,
          { tick: "parcel_search_timeout", outcome: result === null ? "skipped" : "ran" },
        );
      })
      .catch((err) => app.log.error({ err }, "parcel_search_timeout_tick"));
  setTimeout(() => { void runParcelSearchTickLocked(); }, 4_000);
  parcelSearchTimeoutInterval = setInterval(() => { void runParcelSearchTickLocked(); }, parcelSearchTimeoutIntervalMs);

  // Rider tracking watchdog — sweeps active pre-pickup sessions for location-off /
  // no-movement / opposite-direction and warns the rider every N min per the
  // per-service auto-cancel config. Detection + warnings only (Phase B); the
  // auto-cancel + penalty step ships in Phase C. Inert until a service is enabled.
  const riderTrackingWatchdogIntervalMs = 60_000;
  const runRiderTrackingWatchdogLocked = () =>
    withLock("tick:rider-tracking-watchdog", 55_000, () => runRiderTrackingWatchdogTick(app.log))
      .then((result) => {
        incrCounter(
          "tick_runs_total",
          "Polling tick outcomes by lock state",
          1,
          { tick: "rider_tracking_watchdog", outcome: result === null ? "skipped" : "ran" },
        );
      })
      .catch((err) => app.log.error({ err }, "rider_tracking_watchdog_tick"));
  setTimeout(() => { void runRiderTrackingWatchdogLocked(); }, 8_000);
  riderTrackingWatchdogInterval = setInterval(() => { void runRiderTrackingWatchdogLocked(); }, riderTrackingWatchdogIntervalMs);

  // Prevent Services expiry — flips a rule whose `ends_at` has passed to
  // 'expired'. The runtime check is already time-correct without this, but the
  // status write bumps prevent_service_signals, which is what pushes the apps
  // to refetch instantly instead of waiting for their polling interval.
  const preventServicesExpiryIntervalMs = 20_000;
  const runPreventServicesExpiryTickLocked = () =>
    withLock("tick:prevent-services-expiry", 30_000, async () => {
      const { expireDuePreventServiceRules } = await import(
        "./modules/prevent-services/index.js"
      );
      return expireDuePreventServiceRules();
    }, LOCAL_FALLBACK)
      .then((result) => {
        incrCounter(
          "tick_runs_total",
          "Polling tick outcomes by lock state",
          1,
          { tick: "prevent_services_expiry", outcome: result === null ? "skipped" : "ran" },
        );
        if (result != null && result > 0) {
          app.log.info({ expired: result }, "prevent_services_expiry_tick");
        }
      })
      .catch((err) => app.log.error({ err }, "prevent_services_expiry_tick"));
  setTimeout(() => { void runPreventServicesExpiryTickLocked(); }, 6_000);
  setInterval(() => {
    void runPreventServicesExpiryTickLocked();
  }, preventServicesExpiryIntervalMs);

  const orderDispatchWaveIntervalMs = 10_000;
  const runDispatchWaveTickLocked = () =>
    withLock("tick:order-dispatch-waves", 20_000, () => runOrderDispatchWaveTick(app.log), NO_LOCAL_FALLBACK)
      .then((result) => {
        incrCounter(
          "tick_runs_total",
          "Polling tick outcomes by lock state",
          1,
          { tick: "order_dispatch_waves", outcome: result === null ? "skipped" : "ran" },
        );
      })
      .catch((err) => app.log.error({ err }, "order_dispatch_wave_tick"));
  setTimeout(() => { void runDispatchWaveTickLocked(); }, 4_500);
  orderDispatchWaveInterval = setInterval(() => {
    void runDispatchWaveTickLocked();
  }, orderDispatchWaveIntervalMs);
  app.log.info({ intervalMs: orderDispatchWaveIntervalMs }, "order dispatch wave tick started");

  {
    // Payment reconciler — this tick is the one scheduler (U-03, 2026-12-25).
    // payment-worker schedules only with PAYMENT_RECONCILE_SCHEDULE_ENABLED=true,
    // to be set together with RECONCILER_LEGACY_TICK_ENABLED=false.
    if (!env.RECONCILER_LEGACY_TICK_ENABLED) {
      app.log.warn(
        "payment reconcile tick disabled in this process: payment-worker must run with PAYMENT_RECONCILE_SCHEDULE_ENABLED=true, or nothing reconciles pending payments",
      );
    }
    if (env.RECONCILER_LEGACY_TICK_ENABLED) {
      const paymentReconcilerIntervalMs = env.PAYMENT_RECONCILER_INTERVAL_SEC * 1000;
      // Same lock as POST /v1/internal/payments/reconcile (payment-worker), so the
      // two schedulers never sweep at the same time.
      const runPaymentReconcilerLocked = () =>
        runAllPaymentReconcilersLocked(app.log, env.PAYMENT_RECONCILER_INTERVAL_SEC)
          .then((run) => {
            incrCounter(
              "tick_runs_total",
              "Polling tick outcomes by lock state",
              1,
              { tick: "payment_reconciler", outcome: run.ran ? "ran" : "skipped" },
            );
          })
          .catch((err) => app.log.error({ err }, "pending_payment_reconciler"));
      void runPaymentReconcilerLocked();
      pendingPaymentReconcilerInterval = setInterval(() => { void runPaymentReconcilerLocked(); }, paymentReconcilerIntervalMs);
      app.log.info(
        { intervalMs: paymentReconcilerIntervalMs, ttlMs: env.PAYMENT_CONFIRM_WINDOW_MS, lateCapturePolicy: env.PAYMENT_LATE_CAPTURE_POLICY },
        "payment reconciler started (legacy in-process tick + distributed lock)"
      );
    } else {
      app.log.info("payment reconciler in-process tick DISABLED — payment-worker is the driver");
    }

    // Competitor affinity snapshots (city + pincode) — every 24 h; lock TTL 25 h.
    const competitorSnapshotIntervalMs = 24 * 60 * 60 * 1000;
    const competitorSnapshotLockMs = 25 * 60 * 60 * 1000;
    const runCompetitorSnapshotLocked = () =>
      withLock("tick:competitor-snapshots", competitorSnapshotLockMs, () =>
        runCompetitorSnapshotsTick(app.log)
      )
        .then((result) => {
          incrCounter(
            "tick_runs_total",
            "Polling tick outcomes by lock state",
            1,
            { tick: "competitor_snapshots", outcome: result === null ? "skipped" : "ran" }
          );
        })
        .catch((err) => app.log.error({ err }, "competitor_snapshots_tick"));
    void runCompetitorSnapshotLocked();
    competitorSnapshotsInterval = setInterval(() => {
      void runCompetitorSnapshotLocked();
    }, competitorSnapshotIntervalMs);
    app.log.info(
      { intervalHours: 24 },
      "merchant competitor snapshots tick started (city + locality, all stores)"
    );

    // Live ETA engine — every 60 s; lock TTL 75 s.
    const etaLiveTickIntervalMs = 60_000;
    const runEtaLiveTickLocked = () =>
      withLock("tick:eta-live", 75_000, async () => {
        const { runLiveEtaTick } = await import("./modules/eta/eta.live-tick.js");
        return runLiveEtaTick(250);
      })
        .then((result) => {
          incrCounter(
            "tick_runs_total",
            "Polling tick outcomes by lock state",
            1,
            { tick: "eta_live", outcome: result === null ? "skipped" : "ran" },
          );
        })
        .catch((err) => app.log.error({ err }, "eta_live_tick"));
    void runEtaLiveTickLocked();
    etaLiveTickInterval = setInterval(() => {
      void runEtaLiveTickLocked();
    }, etaLiveTickIntervalMs);
    app.log.info({ intervalSeconds: 60 }, "live ETA tick started");

    // GMitra Max subscription auto-renewal — every 10 min; lock TTL 12 min.
    const subscriptionRenewalIntervalMs = 10 * 60 * 1000;
    const subscriptionRenewalLockMs = 12 * 60 * 1000;
    const runSubscriptionRenewalLocked = () =>
      withLock("tick:rider-subscription-renewal", subscriptionRenewalLockMs, async () => {
        const { processRiderSubscriptionRenewals } = await import(
          "./modules/rider/rider-subscription.service.js"
        );
        return processRiderSubscriptionRenewals();
      }, NO_LOCAL_FALLBACK)
        .then((result) => {
          incrCounter(
            "tick_runs_total",
            "Polling tick outcomes by lock state",
            1,
            { tick: "rider_subscription_renewal", outcome: result === null ? "skipped" : "ran" },
          );
        })
        .catch((err) => app.log.error({ err }, "rider_subscription_renewal_tick"));
    void runSubscriptionRenewalLocked();
    subscriptionRenewalInterval = setInterval(() => {
      void runSubscriptionRenewalLocked();
    }, subscriptionRenewalIntervalMs);
    app.log.info({ intervalMinutes: 10 }, "rider subscription renewal tick started");

    const merchantSubscriptionRenewalIntervalMs = 10 * 60 * 1000;
    const merchantSubscriptionRenewalLockMs = 12 * 60 * 1000;
    const runMerchantSubscriptionRenewalLocked = () =>
      withLock("tick:merchant-subscription-renewal", merchantSubscriptionRenewalLockMs, async () => {
        // The lifecycle tick supersedes processMerchantSubscriptionRenewals —
        // it does the same renewal work PLUS logs every attempt to
        // merchant_subscription_renewal_attempts, sends 3-day reminders,
        // sends renewal success/failure emails, and sends expired notices.
        // All passes are idempotent (dedupe_key + UNIQUE constraints).
        const { runMerchantSubscriptionLifecycleTick } = await import(
          "./modules/merchant-partner/merchant-subscription-lifecycle.js"
        );
        return runMerchantSubscriptionLifecycleTick();
      }, NO_LOCAL_FALLBACK)
        .then((result) => {
          incrCounter(
            "tick_runs_total",
            "Polling tick outcomes by lock state",
            1,
            { tick: "merchant_subscription_renewal", outcome: result === null ? "skipped" : "ran" },
          );
        })
        .catch((err) => app.log.error({ err }, "merchant_subscription_renewal_tick"));
    void runMerchantSubscriptionRenewalLocked();
    merchantSubscriptionRenewalInterval = setInterval(() => {
      void runMerchantSubscriptionRenewalLocked();
    }, merchantSubscriptionRenewalIntervalMs);
    app.log.info({ intervalMinutes: 10 }, "merchant subscription renewal tick started");

    const riderLocationMaintenanceHours = env.RIDER_LOCATION_MAINTENANCE_INTERVAL_HOURS;
    const riderLocationMaintenanceIntervalMs = riderLocationMaintenanceHours * 60 * 60 * 1000;
    const riderLocationMaintenanceLockMs = riderLocationMaintenanceIntervalMs + 15 * 60 * 1000;
    const runRiderLocationMaintenanceLocked = () =>
      withLock("tick:rider-location-maintenance", riderLocationMaintenanceLockMs, async () => {
        const { runRiderLocationMaintenanceTick } = await import(
          "./lib/rider-location-maintenance.js"
        );
        return runRiderLocationMaintenanceTick();
      }, LOCAL_FALLBACK)
        .then((result) => {
          if (result) {
            app.log.info(result, "rider_location_maintenance_tick");
          }
        })
        .catch((err) => app.log.error({ err }, "rider_location_maintenance_tick"));
    void runRiderLocationMaintenanceLocked();
    riderLocationMaintenanceInterval = setInterval(() => {
      void runRiderLocationMaintenanceLocked();
    }, riderLocationMaintenanceIntervalMs);
    app.log.info(
      { intervalHours: riderLocationMaintenanceHours },
      "rider location maintenance tick started"
    );
  }
  }

  // Domain event handlers are not pollers — keep them on in local dev.
  registerDomainEventHandlers();

  // Apply other instances' cache invalidations to this instance's L1 (getOrLoad).
  // Shares the one subscriber connection; retries in the background if Redis is down.
  if (process.env.REDIS_URL?.trim()) startInvalidationListener();

  // DB-backed cache versions (migration 0661): commission changes made by any
  // app (dashboard, partner site, SQL) drop this instance's commission entries
  // within one poll (CACHE_VERSION_POLL_MS, default 5 s). No Redis needed.
  registerCommissionVersionListener();
  startCacheVersionPoller(["commission"], app.log);

  // Referral queue: SKIP LOCKED, limit 25. Stays on when DISABLE_BACKGROUND_JOBS
  // so local wallet credits are not stuck behind the heavy-tick kill switch.
  const runReferralQueueTickLocked = () =>
    withLock("tick:referral-reward-queue", 25_000, async () => {
      const { processReferralRewardJobs } = await import("./modules/referral/referral.queue.js");
      return processReferralRewardJobs({ limit: 25 });
    }, NO_LOCAL_FALLBACK)
      .then((result) => {
        incrCounter(
          "tick_runs_total",
          "Polling tick outcomes by lock state",
          1,
          { tick: "referral_reward_queue", outcome: result === null ? "skipped" : "ran" },
        );
      })
      .catch((err) => app.log.error({ err }, "referral_reward_queue_tick"));
  setTimeout(() => { void runReferralQueueTickLocked(); }, 8_000);
  setInterval(() => { void runReferralQueueTickLocked(); }, 30_000);
  app.log.info({ intervalSeconds: 30 }, "referral reward queue tick started");

  const runReferralReconcileTickLocked = () =>
    withLock("tick:referral-reconcile", 120_000, async () => {
      const { runReferralReconciliation } = await import("./modules/referral/referral.queue.js");
      return runReferralReconciliation();
    }, NO_LOCAL_FALLBACK)
      .then((result) => {
        incrCounter(
          "tick_runs_total",
          "Polling tick outcomes by lock state",
          1,
          { tick: "referral_reconcile", outcome: result === null ? "skipped" : "ran" },
        );
      })
      .catch((err) => app.log.error({ err }, "referral_reconcile_tick"));
  setTimeout(() => { void runReferralReconcileTickLocked(); }, 60_000);
  setInterval(() => { void runReferralReconcileTickLocked(); }, 6 * 60 * 60 * 1000);

} catch (error) {
  app.log.error({ error }, "Failed to start server");
  process.exit(1);
}


