/**
 * Merchant store push + in-app notifications (orders, ratings, rider pickup, online status).
 */
import type { Sql } from "postgres";
import { randomUUID } from "node:crypto";
import { isExpoPushTokenString } from "@gatimitra/contracts";
import { sendFcmV1 } from "../modules/notifications/fcmProvider.js";
import {
  merchantAppOrderHref,
  merchantAppOrdersTabHref,
} from "./merchant-app-deeplink.js";

type PushPayload = {
  title: string;
  body: string;
  data?: Record<string, unknown>;
  channelId?: string;
  collapseKey?: string;
  tag?: string;
  playSound?: boolean;
  skipExpo?: boolean;
  sticky?: boolean;
};

export async function getMerchantStorePushTokens(sql: Sql, storeId: number): Promise<string[]> {
  const tokenRows = await sql`
    SELECT token FROM merchant_store_push_tokens WHERE store_id = ${storeId}
  `;
  const storeTokens = (tokenRows as unknown as Array<{ token: string }>)
    .map((t) => t.token)
    .filter(Boolean);

  // Also fan out to parent merchant Expo tokens (same devices often register
  // only in expo_push_tokens with parent_merchant_id as user_id).
  let parentTokens: string[] = [];
  try {
    const parentRows = await sql`
      SELECT ept.expo_push_token AS token
      FROM public.merchant_stores ms
      INNER JOIN public.merchant_parents mp ON mp.id = ms.parent_id
      INNER JOIN public.expo_push_tokens ept
        ON ept.user_id = mp.parent_merchant_id
       AND lower(coalesce(ept.role, 'merchant')) = 'merchant'
      WHERE ms.id = ${storeId}
        AND ms.deleted_at IS NULL
        AND ept.expo_push_token IS NOT NULL
    `;
    parentTokens = (parentRows as unknown as Array<{ token: string }>)
      .map((t) => t.token)
      .filter(Boolean);
  } catch {
    /* parent fan-out is best-effort */
  }

  return [...new Set([...storeTokens, ...parentTokens])];
}

/** Native Android FCM tokens for this store (and parent merchant user). */
export async function getMerchantStoreNativeFcmTokens(
  sql: Sql,
  storeId: number,
  opts?: {
    /**
     * Critical new-order alerts: include tokens with NULL last_seen or any age.
     * Only DeviceNotRegistered / invalid-token purge should drop them — do not
     * gate MERCHANT_NEW_ORDER on 90-day dormancy.
     */
    ignoreStaleness?: boolean;
  }
): Promise<string[]> {
  try {
    // CRITICAL: exclude partnersite/dashboard/browser web FCM tokens.
    // Those share the merchant user_id; treating them as "native" made
    // selectMerchantPushDelivery drop Expo phone tokens, so killed/background
    // pushes only hit the browser and the Partner app never rang.
    const staleFilter = opts?.ignoreStaleness
      ? sql``
      : sql`AND (nd.last_seen_at IS NULL OR nd.last_seen_at >= now() - interval '90 days')`;
    const rows = await sql`
      SELECT DISTINCT nd.native_token AS token
      FROM public.native_device_push_tokens nd
      WHERE nd.token_type = 'fcm'
        AND lower(nd.role) = 'merchant'
        AND lower(coalesce(nd.platform, '')) <> 'web'
        AND lower(coalesce(nd.source, '')) NOT IN ('partnersite', 'browser', 'dashboard')
        AND (
          nd.store_id = ${storeId}
          OR nd.user_id IN (
            SELECT mp.parent_merchant_id::text
            FROM public.merchant_stores ms
            INNER JOIN public.merchant_parents mp ON mp.id = ms.parent_id
            WHERE ms.id = ${storeId}
              AND ms.deleted_at IS NULL
          )
        )
        ${staleFilter}
    `;
    return [
      ...new Set(
        (rows as unknown as Array<{ token: string }>)
          .map((r) => String(r.token ?? "").trim())
          .filter((t) => t.length > 0 && !isExpoPushTokenString(t))
      ),
    ];
  } catch {
    return [];
  }
}

function flattenPushData(data: Record<string, unknown> | undefined): Record<string, string> {
  const out: Record<string, string> = { appRole: "merchant" };
  if (!data) return out;
  for (const [k, v] of Object.entries(data)) {
    if (v === undefined || v === null) continue;
    out[k] = typeof v === "string" ? v : JSON.stringify(v);
  }
  return out;
}

async function sendMerchantNativeFcm(
  tokens: string[],
  payload: PushPayload
): Promise<{ ok: boolean; deadTokens: string[] }> {
  if (!tokens.length) return { ok: false, deadTokens: [] };
  const isNewOrderAlert =
    payload.channelId === "merchant_new_orders_alert" ||
    payload.channelId === "merchant_new_orders_alert_v2" ||
    String(payload.data?.type ?? "").toLowerCase() === "merchant_new_order" ||
    String(payload.data?.template_code ?? "").toUpperCase() === "MERCHANT_NEW_ORDER";
  const data = flattenPushData(payload.data);
  if (isNewOrderAlert) {
    if (!data.title && payload.title) data.title = payload.title;
    if (!data.body && payload.body) data.body = payload.body;
    if (!data.displayOrderId && data.orderShortId) data.displayOrderId = data.orderShortId;
    data.type = "NEW_ORDER";
    data.gmType = data.gmType || "MERCHANT_NEW_ORDER";
  }
  const deepLink =
    typeof payload.data?.url === "string"
      ? String(payload.data.url)
      : typeof payload.data?.deepLink === "string"
        ? String(payload.data.deepLink)
        : typeof payload.data?.deep_link === "string"
          ? String(payload.data.deep_link)
          : null;
  const playSound = payload.playSound !== false;
  const results = await Promise.all(
    tokens.map(async (token) => {
      try {
        const res = await sendFcmV1({
          notificationId: randomUUID(),
          token,
          title: payload.title,
          body: payload.body,
          channelId: payload.channelId ?? "merchant_default",
          sound: isNewOrderAlert ? "notification" : playSound ? "default" : null,
          playSound,
          silent: isNewOrderAlert ? true : false,
          sticky: payload.sticky === true,
          appRole: "merchant",
          priority: isNewOrderAlert ? "critical" : "high",
          collapseKey: payload.collapseKey ?? null,
          tag: payload.tag ?? null,
          data,
          deepLink,
        });
        const tail = token.length > 6 ? token.slice(-6) : "******";
        const sessionId = String(payload.data?.alertSessionId ?? "");
        const orderId = String(payload.data?.orderId ?? payload.data?.foodOrderId ?? "");
        if (res.ok) {
          console.info(
            `[ALERT_ENGINE] FCM_SEND_SUCCESS store token_tail=${tail} messageId=${
              "messageId" in res ? res.messageId : ""
            } orderId=${orderId} alertSessionId=${sessionId} priority=${
              isNewOrderAlert ? "critical" : "high"
            } ts=${Date.now()}`
          );
        } else {
          console.warn(
            `[ALERT_ENGINE] FCM_SEND_FAILED store token_tail=${tail} code=${
              "errorCode" in res ? res.errorCode : ""
            } orderId=${orderId} alertSessionId=${sessionId} ts=${Date.now()}`
          );
        }
        return { token, res };
      } catch {
        return { token, res: { ok: false as const, errorCode: "FCM_THROW", errorMessage: "send failed" } };
      }
    })
  );
  const { isTerminalPushDeliveryError, purgeInvalidPushTokens } = await import(
    "../modules/push/purgeInvalidPushTokens.js"
  );
  const deadTokens = results
    .filter(
      ({ res }) =>
        !res.ok &&
        isTerminalPushDeliveryError(
          "errorCode" in res ? res.errorCode : null,
          "errorMessage" in res ? res.errorMessage : null
        )
    )
    .map(({ token }) => token);
  if (deadTokens.length > 0) {
    void purgeInvalidPushTokens(deadTokens);
  }
  return {
    ok: results.some(({ res }) => res.ok),
    deadTokens,
  };
}

async function sendMerchantExpoPush(tokens: string[], payload: PushPayload): Promise<void> {
  if (payload.skipExpo) return;
  const expoTokens = tokens.filter((t) => isExpoPushTokenString(t));
  if (!expoTokens.length) return;
  const silent = payload.playSound === false;
  const sound =
    payload.channelId === "merchant_new_orders_alert" ||
    payload.channelId === "merchant_new_orders_alert_v2"
      ? "notification"
      : silent
        ? null
        : "default";
  try {
    const { deliverExpoPush } = await import("../modules/push/deliverExpoPush.js");
    await deliverExpoPush({
      to: expoTokens,
      title: payload.title,
      body: payload.body,
      sound,
      channelId: payload.channelId ?? "merchant_default",
      collapseKey: payload.collapseKey ?? undefined,
      // Merchant kitchen alerts must not sit in BullMQ if the worker is down.
      forceInline: true,
      data: {
        ...(payload.data ?? {}),
        skip_in_app_banner: true,
        appRole: "merchant",
        sticky: payload.sticky === true ? "true" : "false",
      },
      screen:
        typeof payload.data?.url === "string"
          ? String(payload.data.url)
          : typeof payload.data?.screen === "string"
            ? String(payload.data.screen)
            : undefined,
    });
  } catch (e) {
    console.warn(
      "[merchant-push] Expo deliver failed; raw fallback",
      (e as Error)?.message ?? e
    );
    // Emergency raw send if queue/inline path throws.
    const messages = expoTokens.map((to) => ({
      to,
      sound,
      title: payload.title,
      body: payload.body,
      data: {
        ...(payload.data ?? {}),
        skip_in_app_banner: true,
        appRole: "merchant",
        sticky: payload.sticky === true ? "true" : "false",
      },
      priority: "high" as const,
      channelId: payload.channelId ?? "merchant_default",
      collapseId: payload.collapseKey ?? undefined,
    }));
    try {
      await fetch("https://exp.host/--/api/v2/push/send", {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Accept-Encoding": "gzip, deflate",
          "Content-Type": "application/json",
        },
        body: JSON.stringify(messages),
      });
    } catch {
      /* best-effort */
    }
  }
}

const STORE_NOTIFY_LAST_META_KEY = "store_notify_last";
const STORE_NOTIFY_IDEM_HOURS = 6;

function readMetaObject(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
}

async function recentlySentStoreTitle(sql: Sql, storeId: number, title: string): Promise<boolean> {
  const rows = await sql`
    SELECT settings_metadata
    FROM merchant_store_settings
    WHERE store_id = ${storeId}
    LIMIT 1
  `;
  const meta = readMetaObject((rows[0] as { settings_metadata?: unknown } | undefined)?.settings_metadata);
  const lastMap = readMetaObject(meta[STORE_NOTIFY_LAST_META_KEY]);
  const lastIso = typeof lastMap[title] === "string" ? String(lastMap[title]) : "";
  if (!lastIso) return false;
  const lastMs = new Date(lastIso).getTime();
  if (!Number.isFinite(lastMs)) return false;
  return Date.now() - lastMs < STORE_NOTIFY_IDEM_HOURS * 60 * 60 * 1000;
}

async function stampStoreNotifyTitle(sql: Sql, storeId: number, title: string): Promise<void> {
  const now = new Date().toISOString();
  const rows = await sql`
    SELECT settings_metadata
    FROM merchant_store_settings
    WHERE store_id = ${storeId}
    LIMIT 1
  `;
  const prevMeta = readMetaObject((rows[0] as { settings_metadata?: unknown } | undefined)?.settings_metadata);
  const lastMap = readMetaObject(prevMeta[STORE_NOTIFY_LAST_META_KEY]);
  const nextMeta = {
    ...prevMeta,
    [STORE_NOTIFY_LAST_META_KEY]: { ...lastMap, [title]: now },
  };
  const metaJson = JSON.stringify(nextMeta);
  if (rows[0]) {
    await sql`
      UPDATE merchant_store_settings
      SET settings_metadata = ${metaJson}::text::jsonb, updated_at = NOW()
      WHERE store_id = ${storeId}
    `;
    return;
  }
  await sql`
    INSERT INTO merchant_store_settings (store_id, settings_metadata)
    VALUES (${storeId}, ${metaJson}::text::jsonb)
  `;
}

export async function insertMerchantStoreNotification(
  sql: Sql,
  args: {
    storeId: number;
    type: "order" | "store" | "system" | "earning";
    title: string;
    body: string;
    orderId?: number | null;
    actionUrl?: string | null;
  }
): Promise<void> {
  // Idempotent for order-linked rows — placement + webhook retries must not
  // create twin "New order!" inbox entries on the same device.
  if (args.orderId != null && Number.isFinite(args.orderId) && args.orderId > 0) {
    await sql`
      INSERT INTO merchant_store_notifications (store_id, type, title, body, read, order_id, action_url)
      SELECT
        ${args.storeId},
        ${args.type},
        ${args.title},
        ${args.body},
        FALSE,
        ${args.orderId},
        ${args.actionUrl ?? null}
      WHERE NOT EXISTS (
        SELECT 1
        FROM merchant_store_notifications n
        WHERE n.store_id = ${args.storeId}
          AND n.order_id = ${args.orderId}
          AND n.title = ${args.title}
          AND n.created_at > now() - interval '6 hours'
      )
    `;
    return;
  }

  // Delist / relist / wallet retries must not recreate an inbox row the merchant
  // already dismissed (Clear all deletes the row, then a retry would bring it back).
  if (await recentlySentStoreTitle(sql, args.storeId, args.title)) {
    return;
  }

  const inserted = await sql`
    INSERT INTO merchant_store_notifications (store_id, type, title, body, read, order_id, action_url)
    SELECT
      ${args.storeId},
      ${args.type},
      ${args.title},
      ${args.body},
      FALSE,
      ${args.orderId ?? null},
      ${args.actionUrl ?? null}
    WHERE NOT EXISTS (
      SELECT 1
      FROM merchant_store_notifications n
      WHERE n.store_id = ${args.storeId}
        AND n.title = ${args.title}
        AND n.created_at > now() - interval '6 hours'
    )
    RETURNING id
  `;
  if ((inserted as unknown as Array<unknown>).length > 0) {
    try {
      await stampStoreNotifyTitle(sql, args.storeId, args.title);
    } catch {
      /* stamp is best-effort; live-row idempotency still holds */
    }
  }
}

/**
 * Decide which tokens actually receive a merchant push.
 *
 * A dual-token Android device registers BOTH an Expo push token and a native FCM token (the push
 * controller registers them together), and each delivers via FCM to the SAME device — so sending to
 * both shows the notification TWICE. While the app is open a JS dedup hides one, but when the app is
 * killed both OS notifications land, which is the "duplicate notifications after reopen" the merchant
 * sees. Prefer native FCM and drop Expo whenever native tokens exist — the same rule
 * notifyMerchantStoreStatus and targetResolver.preferNativeAndroidFcm already apply, so no path
 * double-notifies. Pure + exported for unit testing.
 */
export function selectMerchantPushDelivery(args: {
  /** Tokens from getMerchantStorePushTokens (Expo store + parent, occasionally a stray non-Expo). */
  expoCandidateTokens: string[];
  /** Tokens from getMerchantStoreNativeFcmTokens (already non-Expo FCM). */
  nativeFcmTokens: string[];
  skipExpo?: boolean;
  skipNative?: boolean;
}): { expoTokens: string[]; nativeTokens: string[] } {
  const nativeTokens = args.skipNative
    ? []
    : [
        ...new Set(
          [...args.expoCandidateTokens, ...args.nativeFcmTokens].filter(
            (t) => typeof t === "string" && t.length > 0 && !isExpoPushTokenString(t)
          )
        ),
      ];
  const skipExpo = args.skipExpo === true || nativeTokens.length > 0;
  const expoTokens = skipExpo
    ? []
    : [...new Set(args.expoCandidateTokens.filter((t) => isExpoPushTokenString(t)))];
  return { expoTokens, nativeTokens };
}

async function notifyMerchantStore(
  sql: Sql,
  args: {
    storeId: number;
    type: "order" | "store" | "system" | "earning";
    title: string;
    body: string;
    orderId?: number | null;
    actionUrl?: string | null;
    pushData?: Record<string, unknown>;
    channelId?: string;
    collapseKey?: string;
    tag?: string;
    playSound?: boolean;
    skipExpo?: boolean;
    /** Skip merchant_store_notifications inbox (push-only). */
    skipInbox?: boolean;
    /** Skip native FCM when another path (notificationService) already fans out. */
    skipNative?: boolean;
    /** Critical new-order: include dormant native FCM tokens (any last_seen age). */
    ignoreTokenStaleness?: boolean;
  }
): Promise<void> {
  if (!args.skipInbox) {
    await insertMerchantStoreNotification(sql, args);
  }
  const expoCandidateTokens = await getMerchantStorePushTokens(sql, args.storeId);
  // Default: retain dormant tokens for merchant app pushes. Only explicit
  // ignoreTokenStaleness:false re-enables the 90-day last_seen filter.
  const ignoreStaleness = args.ignoreTokenStaleness !== false;
  const nativeFcmTokens = args.skipNative
    ? []
    : await getMerchantStoreNativeFcmTokens(sql, args.storeId, {
        ignoreStaleness,
      });
  const { expoTokens, nativeTokens } = selectMerchantPushDelivery({
    expoCandidateTokens,
    nativeFcmTokens,
    skipExpo: args.skipExpo,
    skipNative: args.skipNative,
  });
  const pushPayload: PushPayload = {
    title: args.title,
    body: args.body,
    data: args.pushData,
    channelId: args.channelId,
    collapseKey: args.collapseKey,
    tag: args.tag,
    playSound: args.playSound,
  };
  // Prefer native FCM when present (avoids dual-token double tray). If every
  // native send fails (stale/unregistered token), fall back to Expo so
  // background/killed new-order alerts are not black-holed.
  if (nativeTokens.length > 0) {
    console.info(
      `[ALERT_ENGINE] TOKEN_VALID store=${args.storeId} nativeCount=${nativeTokens.length} ` +
        `expoCount=${expoTokens.length} token_tail=${nativeTokens[0].slice(-6)} ` +
        `orderId=${args.pushData?.orderId ?? args.orderId ?? ""} ` +
        `alertSessionId=${args.pushData?.alertSessionId ?? ""} ts=${Date.now()}`
    );
    const nativeResult = await sendMerchantNativeFcm(nativeTokens, pushPayload);
    // No companion start FCM: the primary silent payload already carries
    // gmAlertAction=start + alertSessionId. CriticalAlertMessagingService starts
    // the FGS from that single message — a second start wake was a duplicate source.
    if (!nativeResult.ok) {
      const expoFallback = [
        ...new Set(expoCandidateTokens.filter((t) => isExpoPushTokenString(t))),
      ];
      if (expoFallback.length > 0 && args.skipExpo !== true) {
        console.warn(
          `[merchant-push] native FCM failed for store=${args.storeId}; falling back to ${expoFallback.length} Expo token(s)`
        );
        await sendMerchantExpoPush(expoFallback, { ...pushPayload, skipExpo: false });
      }
    }
  } else if (expoTokens.length > 0) {
    await sendMerchantExpoPush(expoTokens, pushPayload);
  } else {
    const isCriticalNewOrder =
      args.channelId === "merchant_new_orders_alert" ||
      args.channelId === "merchant_new_orders_alert_v2" ||
      String(args.pushData?.type ?? "").toLowerCase() === "merchant_new_order" ||
      String(args.pushData?.template_code ?? "").toUpperCase() === "MERCHANT_NEW_ORDER";
    if (isCriticalNewOrder) {
      console.error(
        `[ALERT_ENGINE] TOKEN_MISSING store=${args.storeId} orderId=${args.pushData?.orderId ?? args.orderId ?? ""} ` +
          `alertSessionId=${args.pushData?.alertSessionId ?? ""} ts=${Date.now()} ` +
          `(inbox may exist; FCM not sent)`,
      );
    } else {
      console.warn(
        `[merchant-push] no Expo/native tokens for store=${args.storeId} type=${args.type}`,
      );
    }
  }
}

async function getMerchantStoreScopedNativeFcmTokens(
  sql: Sql,
  storeId: number
): Promise<string[]> {
  try {
    const rows = await sql`
      SELECT DISTINCT nd.native_token AS token
      FROM public.native_device_push_tokens nd
      WHERE nd.token_type = 'fcm'
        AND lower(nd.role) = 'merchant'
        -- Devices of this store, and the owner's devices not yet linked to any store.
        AND (nd.store_id = ${storeId} OR (nd.store_id IS NULL AND nd.user_id IN (
          SELECT mp.parent_merchant_id::text
          FROM public.merchant_stores ms
          INNER JOIN public.merchant_parents mp ON mp.id = ms.parent_id
          WHERE ms.id = ${storeId} AND ms.deleted_at IS NULL)))
        AND lower(coalesce(nd.platform, '')) <> 'web'
        AND lower(coalesce(nd.source, '')) NOT IN ('partnersite', 'browser', 'dashboard')
    `;
    const scoped = [
      ...new Set(
        (rows as unknown as Array<{ token: string }>)
          .map((r) => String(r.token ?? "").trim())
          .filter((t) => t.length > 0 && !isExpoPushTokenString(t))
      ),
    ];
    if (scoped.length > 0) return scoped;
  } catch {
    /* fall through to parent-scoped tokens */
  }
  return getMerchantStoreNativeFcmTokens(sql, storeId);
}

const STORE_STATUS_FCM_TAG = "merchant-store-status";
/** Must match apps/merchant_app STORE_STATUS_CHANNEL_ID (v2 — shade-visible). */
const STORE_STATUS_CHANNEL_ID = "merchant_store_status_v2";

type StoreStatusPushState = "ONLINE" | "OUT_OF_TIMINGS" | "RECONNECT";

function withTheStoreName(name: string): string {
  return /^the\s/i.test(name) ? name : `The ${name}`;
}

async function merchantStoreStatusContext(
  sql: Sql,
  storeId: number
): Promise<{ storeName: string | null; merchantId: string | null }> {
  const rows = await sql`
    SELECT ms.store_name AS store_name, mp.parent_merchant_id AS merchant_id
    FROM merchant_stores ms
    LEFT JOIN merchant_parents mp ON mp.id = ms.parent_id
    WHERE ms.id = ${storeId} AND ms.deleted_at IS NULL
    LIMIT 1
  `;
  const row = rows[0] as { store_name?: string | null; merchant_id?: string | null } | undefined;
  const storeName = String(row?.store_name ?? "").trim();
  const merchantId = String(row?.merchant_id ?? "").trim();
  return {
    storeName: storeName.length > 0 ? storeName : null,
    merchantId: merchantId.length > 0 ? merchantId : null,
  };
}

function storeStatusCopy(
  state: StoreStatusPushState,
  storeName: string | null
): { title: string; body: string; url: string; screen: string } {
  if (state === "ONLINE") {
    return {
      title: storeName ? `🟢 ${withTheStoreName(storeName)} is online` : "🟢 Your store is online",
      body: "Waiting for orders",
      url: "/(tabs)/",
      screen: "home",
    };
  }
  if (state === "OUT_OF_TIMINGS") {
    return {
      title: storeName
        ? `🔴 ${withTheStoreName(storeName)} is out of delivery timings`
        : "🔴 Your store is out of delivery timings",
      body: "Go online now to receive orders",
      url: "/restaurant-status",
      screen: "restaurant_status",
    };
  }
  return {
    title: "Reconnect to receive orders",
    body: storeName
      ? `${storeName}: Your device was restarted. Open the app to resume order notifications.`
      : "Your device was restarted. Open the app to resume order notifications.",
    url: "/",
    screen: "home",
  };
}

function formatMerchantKitchenTrayBody(breakdown: {
  pending_accept: number;
  preparing: number;
  ready: number;
  out_for_delivery: number;
}): string {
  // Zomato-style: only non-zero stages (auto-hide at 0). Killed apps get this
  // via FCM sticky tag so Prep/Ready/Out update without opening the app.
  const parts: string[] = [];
  if (breakdown.preparing > 0) parts.push(`🍳 ${breakdown.preparing} preparing`);
  if (breakdown.ready > 0) parts.push(`✅ ${breakdown.ready} ready`);
  if (breakdown.out_for_delivery > 0) {
    parts.push(`🛵 ${breakdown.out_for_delivery} out for delivery`);
  }
  if (breakdown.pending_accept > 0) {
    parts.push(`🔔 ${breakdown.pending_accept} new`);
  }
  return parts.length > 0 ? parts.join("\n") : "Waiting for orders";
}

/**
 * Persistent store-status tray (ONLINE / OUT_OF_TIMINGS / RECONNECT).
 * Native FCM with a stable tag updates in place. Not a NEW_ORDER alert.
 * ONLINE body reflects kitchen breakdown so killed apps never stay on
 * "Waiting for orders" while live orders exist.
 */
export async function notifyMerchantStoreStatus(
  sql: Sql,
  storeId: number,
  state: StoreStatusPushState,
  opts?: { eventId?: string; kitchenSubtitle?: string | null }
): Promise<void> {
  const { storeName, merchantId } = await merchantStoreStatusContext(sql, storeId);
  const copy = storeStatusCopy(state, storeName);
  let body = copy.body;
  let url = copy.url;
  let preparing = 0;
  let ready = 0;
  let outForDelivery = 0;
  let pendingAccept = 0;
  let activeOrders = 0;
  if (state === "ONLINE") {
    const breakdown = await countActiveOrdersBreakdownForStore(sql, storeId);
    preparing = breakdown.preparing;
    ready = breakdown.ready;
    outForDelivery = breakdown.out_for_delivery;
    pendingAccept = breakdown.pending_accept;
    activeOrders = breakdown.active_orders;
    body = formatMerchantKitchenTrayBody(breakdown);
    // Rider urgency lines stay on their own heads-up — don't pollute Zomato sticky body.
    if (activeOrders > 0) url = "/(tabs)/orders?tab=active";
  }
  const eventId = opts?.eventId ?? `STORE_STATUS:${state}:${storeId}:${Date.now()}`;
  const timestamp = new Date().toISOString();
  const nativeTokens = await getMerchantStoreScopedNativeFcmTokens(sql, storeId);
  const expoTokens = nativeTokens.length > 0 ? [] : await getMerchantStorePushTokens(sql, storeId);
  const pushPayload: PushPayload = {
    title: copy.title,
    body,
    channelId: STORE_STATUS_CHANNEL_ID,
    collapseKey: `gm_store_status_${storeId}`,
    tag: STORE_STATUS_FCM_TAG,
    // Offline / reconnect: audible heads-up. ONLINE sticky stays quiet.
    playSound: state !== "ONLINE",
    sticky: state === "ONLINE",
    skipExpo: nativeTokens.length > 0,
    data: {
      type: "STORE_STATUS",
      notificationType: "STORE_STATUS",
      state,
      merchantId: merchantId ?? String(storeId),
      storeId,
      storeName: storeName ?? "",
      eventId,
      timestamp,
      url,
      screen: copy.screen,
      refreshLiveOrders: true,
      activeOrdersCount: activeOrders,
      preparing,
      ready,
      outForDelivery,
      pendingAccept,
      stickySubtitle: opts?.kitchenSubtitle ?? "",
      kitchenBody: body,
    },
  };
  console.info(
    `[STORE_STATUS_NOTIFICATION] merchantId=${merchantId ?? ""} storeId=${storeId} storeName=${storeName ?? "Your store"} state=${state} source=FCM notificationId=${STORE_STATUS_FCM_TAG} action=POSTED eventId=${eventId} body=${body.slice(0, 80)}`
  );
  if (nativeTokens.length > 0) {
    const nativeResult = await sendMerchantNativeFcm(nativeTokens, pushPayload);
    if (!nativeResult.ok) {
      const expoFallback =
        expoTokens.length > 0
          ? expoTokens
          : [...new Set((await getMerchantStorePushTokens(sql, storeId)).filter((t) => isExpoPushTokenString(t)))];
      if (expoFallback.length > 0) {
        console.warn(
          `[STORE_STATUS_NOTIFICATION] native FCM failed for store=${storeId}; falling back to Expo`
        );
        await sendMerchantExpoPush(expoFallback, { ...pushPayload, skipExpo: false });
      }
    }
    return;
  }
  await sendMerchantExpoPush(expoTokens, pushPayload);
}

/** Idle / online reminder when store starts accepting orders — same copy as waiting-for-order inbox. */
export async function notifyMerchantStoreOnline(sql: Sql, storeId: number): Promise<void> {
  const { ensureWaitingForOrderInbox, setGoOnlinePromptActive } = await import(
    "./merchant-waiting-for-order.js"
  );
  await ensureWaitingForOrderInbox(storeId);
  // Store is online again → end the closed session so a future close may prompt once more (§40).
  await setGoOnlinePromptActive(storeId, false).catch(() => undefined);
  // Tray FCM is independent of inbox idempotency — always update the same tag.
  await notifyMerchantStoreStatus(sql, storeId, "ONLINE");
}

async function merchantStoreDisplayName(sql: Sql, storeId: number): Promise<string | null> {
  const { storeName } = await merchantStoreStatusContext(sql, storeId);
  return storeName;
}

/** Outside scheduled delivery slot OR manual offline — Zomato-style tray. */
export async function notifyMerchantOutsideDeliveryTimings(sql: Sql, storeId: number): Promise<void> {
  const storeName = await merchantStoreDisplayName(sql, storeId);
  const titled = storeName
    ? `🔴 ${withTheStoreName(storeName)} is out of delivery timings`
    : "🔴 Your store is out of delivery timings";
  const body = "Go online now to receive orders";
  // Inbox once per 12h; tray FCM always updates immediately (same tag, no stack).
  const recent = await sql`
    SELECT 1 FROM merchant_store_notifications
    WHERE store_id = ${storeId}
      AND title = ${titled}
      AND created_at > now() - interval '12 hours'
    LIMIT 1
  `;
  if (recent.length === 0) {
    await insertMerchantStoreNotification(sql, {
      storeId,
      type: "store",
      title: titled,
      body,
      actionUrl: "/restaurant-status",
    }).catch(() => undefined);
  }
  await notifyMerchantStoreStatus(sql, storeId, "OUT_OF_TIMINGS", {
    eventId: `STORE_STATUS:OUT_OF_TIMINGS:${storeId}:${Date.now()}`,
  });
}

/** Delivery slot is active but store is still offline — prompt merchant to go online. */
export async function notifyMerchantGoOnlinePrompt(sql: Sql, storeId: number): Promise<void> {
  // §12/§40: the schedule tick runs every ~30s. "within hours + auto-open off + closed" is a STABLE
  // state, not a repeating event — the prompt must fire ONCE per closed session, never every cycle.
  // Transition guard (persisted flag), cleared when the store next comes online.
  const { isGoOnlinePromptActive, setGoOnlinePromptActive } = await import(
    "./merchant-waiting-for-order.js"
  );
  if (await isGoOnlinePromptActive(storeId)) return;
  await notifyMerchantOutsideDeliveryTimings(sql, storeId);
  await setGoOnlinePromptActive(storeId, true).catch(() => undefined);
}

export async function notifyMerchantNewRating(
  sql: Sql,
  args: {
    storeId: number;
    stars: number;
    customerName: string;
    displayOrderId: string;
    foodOrderId: number | null;
  }
): Promise<void> {
  const shortName = args.customerName.trim() || "Customer";
  if (args.stars <= 3) {
    await notifyMerchantNewComplaint(sql, {
      storeId: args.storeId,
      customerName: shortName,
      displayOrderId: args.displayOrderId,
      preview: `${args.stars}★ rating`,
    });
    return;
  }
  const title = `${args.stars} stars given by ${shortName}`;
  const body = `New rating on order ID: ${args.displayOrderId}. Click to view details.`;
  const actionUrl = args.foodOrderId != null ? `/order/${args.foodOrderId}` : "/(tabs)/reviews";
  await notifyMerchantStore(sql, {
    storeId: args.storeId,
    type: "system",
    title,
    body,
    orderId: args.foodOrderId,
    actionUrl,
    channelId: "merchant_order_lifecycle",
    playSound: true,
    collapseKey: `gm_rating_${args.foodOrderId ?? args.displayOrderId}`,
    tag: `merchant-rating-${args.foodOrderId ?? args.displayOrderId}`,
    pushData: {
      type: "merchant_rating",
      orderId: args.displayOrderId,
      foodOrderId: args.foodOrderId,
      url: actionUrl,
      screen: "reviews",
    },
  });
}

/** OS push only (no in-app inbox / floating bubble) when a store receives a complaint. */
export async function notifyMerchantNewComplaint(
  sql: Sql,
  args: {
    storeId: number;
    customerName: string;
    displayOrderId?: string | null;
    preview?: string | null;
  }
): Promise<void> {
  if (!Number.isInteger(args.storeId) || args.storeId < 1) return;
  const name = args.customerName.trim() || "Customer";
  const orderBit = args.displayOrderId?.trim() ? ` on ${args.displayOrderId.trim()}` : "";
  const preview = (args.preview ?? "").trim();
  const title = "New complaint";
  const body = preview
    ? `${name}: ${preview}`.slice(0, 180)
    : `${name} submitted a complaint${orderBit}.`;
  await notifyMerchantStore(sql, {
    storeId: args.storeId,
    type: "system",
    title,
    body,
    skipInbox: true,
    channelId: "merchant_complaints",
    playSound: true,
    actionUrl: "/(tabs)/complaints",
    collapseKey: `gm_complaint_${args.storeId}_${Date.now()}`,
    tag: `merchant-complaint-${args.storeId}-${Date.now()}`,
    pushData: {
      type: "merchant_complaint",
      url: "/(tabs)/complaints",
      screen: "complaints",
    },
  });
}

/**
 * New-order tray alert via store Expo + native FCM (background/killed safe).
 * Used by notifyMerchantStoreNewOrder — pairs with v2 in_app audit row.
 */
export async function notifyMerchantStoreNewOrderPush(
  sql: Sql,
  args: {
    storeId: number;
    title: string;
    body: string;
    foodOrderId: number | null;
    orderIdText: string;
    displayId: string;
    href: string;
    itemCount: number;
    amount: number;
    customerName: string;
    itemsJson?: string;
    specialInstructions?: string;
    paymentMethod?: string;
    expiresAt?: string;
  }
): Promise<void> {
  if (!Number.isInteger(args.storeId) || args.storeId < 1) return;
  console.info(
    `[ALERT_ENGINE] BACKEND_SEND_START store=${args.storeId} orderId=${args.orderIdText} ` +
      `alertSessionId=MERCHANT_NEW_ORDER:${args.foodOrderId ?? args.orderIdText}:${args.storeId} ts=${Date.now()}`
  );
  await notifyMerchantStore(sql, {
    storeId: args.storeId,
    type: "order",
    title: args.title,
    body: args.body,
    orderId: args.foodOrderId,
    actionUrl: args.href,
    channelId: "merchant_new_orders_alert_v2",
    skipInbox: true,
    playSound: true,
    // Critical new-order: do not drop dormant FCM tokens on last_seen age alone.
    ignoreTokenStaleness: true,
    // Unique per order so multiple pending new-orders never replace each other.
    collapseKey: `gm_new_order_${args.foodOrderId ?? args.orderIdText}`,
    tag: `merchant-new-order-${args.foodOrderId ?? args.orderIdText}`,
    pushData: {
      type: "merchant_new_order",
      event: "NEW_ORDER",
      template_code: "MERCHANT_NEW_ORDER",
      gmType: "MERCHANT_NEW_ORDER",
      // Canonical native session key = numeric food id when known (matches STOP).
      orderId:
        args.foodOrderId != null ? String(args.foodOrderId) : args.orderIdText,
      foodOrderId: args.foodOrderId != null ? String(args.foodOrderId) : "",
      coreOrderId: args.orderIdText,
      formattedOrderId: args.displayId,
      displayOrderId: args.displayId,
      orderShortId: args.displayId,
      title: args.title,
      body: args.body,
      itemCount: String(args.itemCount),
      amount: args.amount > 0 ? String(args.amount) : "",
      customerName: args.customerName,
      storeId: String(args.storeId),
      url: args.href,
      screen: "new_order",
      skip_in_app_banner: true,
      refreshLiveOrders: true,
      stickySubtitle: `New order · #${args.displayId}`,
      alertStartedAt: String(Date.now()),
      alertSessionId: `MERCHANT_NEW_ORDER:${args.foodOrderId ?? args.orderIdText}:${args.storeId}`,
      gmAlertAction: "start",
      soundType: "notification",
      itemsJson: String(args.itemsJson ?? "").slice(0, 1800),
      specialInstructions: String(args.specialInstructions ?? "").slice(0, 240),
      paymentMethod: String(args.paymentMethod ?? "").slice(0, 40),
      expiresAt: String(args.expiresAt ?? ""),
    },
  });
}

/** Tell every logged-in Partner device to drop this order alert (global stop). */
export async function notifyMerchantOrderAlertStop(
  sql: Sql,
  args: {
    storeId: number;
    foodOrderId: number;
    formattedOrderId?: string | null;
    stopAtMs?: number;
    status?: string;
  }
): Promise<void> {
  if (!Number.isInteger(args.storeId) || args.storeId < 1) return;
  if (!Number.isInteger(args.foodOrderId) || args.foodOrderId < 1) return;
  const tokens = await getMerchantStoreNativeFcmTokens(sql, args.storeId, {
    ignoreStaleness: true,
  });
  if (tokens.length === 0) return;
  const stopAtMs = args.stopAtMs ?? Date.now();
  const status = String(args.status ?? "TERMINAL").trim().toUpperCase() || "TERMINAL";
  const formatted = String(args.formattedOrderId ?? "").trim();
  const { sendCriticalAlertControlFcm } = await import("./critical-alert-control.js");
  await sendCriticalAlertControlFcm({
    tokens,
    action: "stop",
    alertSessionId: `MERCHANT_NEW_ORDER:${args.foodOrderId}:${args.storeId}`,
    appRole: "merchant",
    data: {
      type: "NEW_ORDER",
      gmType: "MERCHANT_NEW_ORDER",
      event: "STOP_ALERT",
      foodOrderId: String(args.foodOrderId),
      storeId: String(args.storeId),
      // Canonical numeric food id — also echoed as orderId for older native parsers.
      orderId: String(args.foodOrderId),
      ...(formatted
        ? {
            formattedOrderId: formatted,
            displayOrderId: formatted,
          }
        : {}),
      alertStopAt: String(stopAtMs),
      alertEventVersion: String(stopAtMs),
      terminalStatus: status,
      // Explicit: this is lifecycle termination, never a device-local mute.
      scope: "global_order_stop",
    },
  });
}

/** Rider accepted the delivery — merchant gets a lifecycle heads-up. */
export async function notifyMerchantRiderAssigned(
  sql: Sql,
  args: {
    storeId: number;
    displayOrderId: string;
    riderName: string;
    foodOrderId: number | null;
  }
): Promise<void> {
  if (!Number.isInteger(args.storeId) || args.storeId < 1) return;
  const rider = args.riderName.trim() || "Rider";
  const id = args.displayOrderId.startsWith("#")
    ? args.displayOrderId
    : `#${args.displayOrderId}`;
  const title = `Rider assigned · Order ${id}`;
  const body = `${rider} is on the way to your store for pickup.`;
  const actionUrl =
    args.foodOrderId != null ? `/order/${args.foodOrderId}` : "/(tabs)/orders";
  await notifyMerchantStore(sql, {
    storeId: args.storeId,
    type: "order",
    title,
    body,
    orderId: args.foodOrderId,
    actionUrl,
    channelId: "merchant_order_lifecycle",
    skipInbox: true,
    playSound: true,
    collapseKey: `gm_rider_assigned_${args.foodOrderId ?? args.displayOrderId}`,
    tag: `merchant-rider-assigned-${args.foodOrderId ?? args.displayOrderId}`,
    pushData: {
      type: "merchant_rider_assigned",
      stage: "RIDER_ASSIGNED",
      refreshLiveOrders: true,
      stickySubtitle: `Rider assigned · Order ${id}`,
      orderId: args.displayOrderId,
      foodOrderId: args.foodOrderId,
      url: actionUrl,
    },
  });
  await notifyMerchantStoreStatus(sql, args.storeId, "ONLINE", {
    kitchenSubtitle: `Rider assigned · Order ${id}`,
    eventId: `STORE_STATUS:RIDER_ASSIGNED:${args.storeId}:${Date.now()}`,
  }).catch(() => undefined);
}

export async function notifyMerchantRiderReachedPickup(
  sql: Sql,
  args: {
    storeId: number;
    displayOrderId: string;
    riderName: string;
    foodOrderId: number | null;
    pickupOtp?: string | null;
    freeWaitSeconds?: number | null;
  }
): Promise<void> {
  const breakdown = await countActiveOrdersBreakdownForStore(sql, args.storeId);
  const rider = args.riderName.trim() || "Rider";
  const otp = (args.pickupOtp ?? "").trim();
  const titledRider = /^the\s/i.test(rider) ? rider : `The ${rider}`;
  // Heads-up (not sticky): "The {rider} is waiting for pickup. Please hand over…"
  const title = `${titledRider} is waiting for pickup`;
  const asap = "Please hand over the order ASAP to avoid delays.";
  const body = otp ? `${asap} OTP ${otp}.` : asap;
  const actionUrl = args.foodOrderId != null ? `/order/${args.foodOrderId}` : "/(tabs)/orders";
  await notifyMerchantStore(sql, {
    storeId: args.storeId,
    type: "order",
    title,
    body,
    orderId: args.foodOrderId,
    actionUrl,
    channelId: "merchant_order_lifecycle",
    playSound: true,
    collapseKey: `gm_rider_pickup_${args.foodOrderId ?? args.displayOrderId}`,
    tag: `merchant-rider-pickup-${args.foodOrderId ?? args.displayOrderId}`,
    pushData: {
      type: "merchant_rider_pickup",
      refreshLiveOrders: true,
      activeOrdersCount: breakdown.active_orders,
      preparing: breakdown.preparing,
      ready: breakdown.ready,
      outForDelivery: breakdown.out_for_delivery,
      pendingAccept: breakdown.pending_accept,
      pickupOtp: otp || undefined,
      orderId: args.displayOrderId,
      foodOrderId: args.foodOrderId,
      url: actionUrl,
    },
  });
  // Refresh Zomato-style Prep/Ready/Out sticky (no rider text in sticky body).
  await notifyMerchantStoreStatus(sql, args.storeId, "ONLINE", {
    eventId: `STORE_STATUS:RIDER_PICKUP:${args.storeId}:${Date.now()}`,
  }).catch(() => undefined);
}

/**
 * Free-wait window ended while rider is still at store — PRIORITY push.
 * Idempotent via notification service key MERCHANT_RIDER_FREE_WAIT:{foodOrderId}.
 */
export async function notifyMerchantRiderFreeWaitExceeded(
  sql: Sql,
  args: {
    storeId: number;
    displayOrderId: string;
    riderName: string;
    foodOrderId: number;
    waitSeconds: number;
    pickupOtp?: string | null;
  }
): Promise<void> {
  if (!Number.isInteger(args.foodOrderId) || args.foodOrderId < 1) return;
  const breakdown = await countActiveOrdersBreakdownForStore(sql, args.storeId);
  const rider = args.riderName.trim() || "Rider";
  const mins = Math.max(1, Math.round(args.waitSeconds / 60));
  const otp = (args.pickupOtp ?? "").trim();
  const title = `PRIORITY: Order ${args.displayOrderId}`;
  const body = otp
    ? `${rider} waiting ${mins}+ min. Hand over now · OTP ${otp}`
    : `${rider} has been waiting ${mins}+ min. Hand over the order now.`;
  const actionUrl = `/order/${args.foodOrderId}`;
  await notifyMerchantStore(sql, {
    storeId: args.storeId,
    type: "order",
    title,
    body,
    orderId: args.foodOrderId,
    actionUrl,
    channelId: "merchant_order_lifecycle",
    playSound: true,
    collapseKey: `gm_rider_wait_${args.foodOrderId}`,
    tag: `merchant-rider-wait-${args.foodOrderId}`,
    pushData: {
      type: "merchant_rider_wait_priority",
      refreshLiveOrders: true,
      activeOrdersCount: breakdown.active_orders,
      preparing: breakdown.preparing,
      ready: breakdown.ready,
      outForDelivery: breakdown.out_for_delivery,
      pendingAccept: breakdown.pending_accept,
      stickySubtitle: `PRIORITY · ${rider} waiting`,
      waitSeconds: args.waitSeconds,
      pickupOtp: otp || undefined,
      orderId: args.displayOrderId,
      foodOrderId: args.foodOrderId,
      url: actionUrl,
      idempotencyKey: `MERCHANT_RIDER_FREE_WAIT:${args.foodOrderId}`,
    },
  });
}

const LIFECYCLE_STAGES = new Set([
  "PREPARING",
  "ACCEPTED",
  "READY",
  "READY_FOR_PICKUP",
  "OUT_FOR_DELIVERY",
  "PICKED_UP",
  "HANDED_OVER",
  "IN_TRANSIT",
  "DISPATCHED",
  "CANCELLED",
  "DELIVERED",
  "COMPLETED",
  "RTO",
  "SCHEDULED",
  "PREORDER",
  "PRE_ORDER",
]);

function lifecycleCopy(
  stage: string,
  displayOrderId: string,
  reason?: string | null
): { title: string; body: string; subtitle: string } {
  const id = displayOrderId.startsWith("#") ? displayOrderId : `#${displayOrderId}`;
  const s = stage.toUpperCase();
  if (s === "CANCELLED") {
    const why = (reason ?? "").trim();
    return {
      title: `Order ${id} cancelled`,
      body: why ? why : "Order was cancelled. Tap to view.",
      subtitle: `Order ${id} cancelled`,
    };
  }
  if (s === "RTO") {
    return {
      title: `Order ${id} returned (RTO)`,
      body: "Tap to view this order",
      subtitle: `Order ${id} RTO`,
    };
  }
  if (s === "SCHEDULED" || s === "PREORDER" || s === "PRE_ORDER") {
    return {
      title: `Scheduled order ${id}`,
      body: "Tap to view this scheduled order",
      subtitle: `Order ${id} scheduled`,
    };
  }
  if (s === "DELIVERED" || s === "COMPLETED") {
    return {
      title: `Order ${id} delivered`,
      body: "Tap to view this order",
      subtitle: `Order ${id} delivered`,
    };
  }
  if (s === "READY" || s === "READY_FOR_PICKUP") {
    return {
      title: `Order ${id} is ready`,
      body: "Ready for pickup — tap to view",
      subtitle: `Order ${id} is ready`,
    };
  }
  if (s === "OUT_FOR_DELIVERY" || s === "PICKED_UP" || s === "HANDED_OVER") {
    return {
      title: `Order ${id} handed over`,
      body: "Handed over to delivery partner — tap to view",
      subtitle: `Order ${id} handed over`,
    };
  }
  if (s === "IN_TRANSIT" || s === "DISPATCHED") {
    return {
      title: `Order ${id} out for delivery`,
      body: "On the way to customer — tap to view",
      subtitle: `Order ${id} out for delivery`,
    };
  }
  // PREPARING / ACCEPTED
  return {
    title: `Order ${id} is preparing`,
    body: "Kitchen started — tap to view",
    subtitle: `Order ${id} is preparing`,
  };
}

async function countActiveOrdersBreakdownForStore(
  sql: Sql,
  storeId: number
): Promise<{
  active_orders: number;
  pending_accept: number;
  preparing: number;
  ready: number;
  out_for_delivery: number;
}> {
  const rows = await sql`
    SELECT
      COUNT(*) FILTER (
        WHERE upper(COALESCE(f.order_status, '')) IN (
          'CREATED', 'NEW', 'PLACED',
          'ACCEPTED', 'PREPARING',
          'READY_FOR_PICKUP', 'READY',
          'OUT_FOR_DELIVERY', 'PICKED_UP', 'IN_TRANSIT', 'DISPATCHED'
        )
      )::int AS active_orders,
      COUNT(*) FILTER (
        WHERE upper(COALESCE(f.order_status, '')) IN ('CREATED', 'NEW', 'PLACED')
      )::int AS pending_accept,
      COUNT(*) FILTER (
        WHERE upper(COALESCE(f.order_status, '')) IN ('ACCEPTED', 'PREPARING')
      )::int AS preparing,
      COUNT(*) FILTER (
        WHERE upper(COALESCE(f.order_status, '')) IN ('READY_FOR_PICKUP', 'READY')
      )::int AS ready,
      COUNT(*) FILTER (
        WHERE upper(COALESCE(f.order_status, '')) IN (
          'OUT_FOR_DELIVERY', 'PICKED_UP', 'IN_TRANSIT', 'DISPATCHED'
        )
      )::int AS out_for_delivery
    FROM orders_food f
    WHERE f.merchant_store_id = ${storeId}
  `;
  const r = rows[0] as Record<string, number> | undefined;
  const n = (v: unknown) => {
    const x = Number(v ?? 0);
    return Number.isFinite(x) && x > 0 ? Math.floor(x) : 0;
  };
  return {
    active_orders: n(r?.active_orders),
    pending_accept: n(r?.pending_accept),
    preparing: n(r?.preparing),
    ready: n(r?.ready),
    out_for_delivery: n(r?.out_for_delivery),
  };
}

async function countActiveOrdersForStore(sql: Sql, storeId: number): Promise<number> {
  const b = await countActiveOrdersBreakdownForStore(sql, storeId);
  return b.active_orders;
}

/**
 * Stage / cancel push to merchant *store* tokens (works in background/killed).
 * Includes activeOrdersCount + stage breakdown so the sticky tray can update
 * without an API call (Zomato-style preparing/ready line).
 */
export async function notifyMerchantOrderLifecycle(
  sql: Sql,
  args: {
    storeId: number;
    foodOrderId: number | null;
    displayOrderId: string;
    stage: string;
    reason?: string | null;
  }
): Promise<void> {
  const stage = String(args.stage ?? "").trim().toUpperCase();
  if (!LIFECYCLE_STAGES.has(stage)) return;
  if (!Number.isInteger(args.storeId) || args.storeId < 1) return;

  const breakdown = await countActiveOrdersBreakdownForStore(sql, args.storeId);
  const activeOrdersCount = breakdown.active_orders;
  const copy = lifecycleCopy(stage, args.displayOrderId, args.reason);
  const actionUrl =
    args.foodOrderId != null
      ? merchantAppOrderHref(args.foodOrderId)
      : merchantAppOrdersTabHref(stage);
  const orderKey = args.foodOrderId ?? args.displayOrderId;

  // Always send a heads-up lifecycle push (preparing / ready / out / cancel / …)
  // PLUS update the ONLINE sticky. Sticky-only was silencing Partner when the
  // app was backgrounded/killed — merchants only saw "🍳 N preparing" updates.
  await notifyMerchantStore(sql, {
    storeId: args.storeId,
    type: "order",
    title: copy.title,
    body: copy.body,
    orderId: args.foodOrderId,
    actionUrl,
    channelId: "merchant_order_lifecycle",
    playSound: true,
    skipInbox: stage !== "CANCELLED" && stage !== "DELIVERED",
    collapseKey: `gm_lifecycle_${orderKey}_${stage}`,
    tag: `merchant-lifecycle-${orderKey}-${stage}`,
    pushData: {
      type: "merchant_order_lifecycle",
      stage,
      refreshLiveOrders: true,
      activeOrdersCount,
      preparing: breakdown.preparing,
      ready: breakdown.ready,
      outForDelivery: breakdown.out_for_delivery,
      pendingAccept: breakdown.pending_accept,
      stickySubtitle: copy.subtitle,
      orderId: args.displayOrderId,
      foodOrderId: args.foodOrderId,
      url: actionUrl,
    },
  });

  // Keep the persistent ONLINE sticky in sync (Prep / Ready / Out counts).
  // Includes CANCELLED/DELIVERED so zeroed stages auto-hide and idle returns
  // to "Waiting for orders" even when the merchant app is killed (FCM tag).
  await notifyMerchantStoreStatus(sql, args.storeId, "ONLINE", {
    eventId: `STORE_STATUS:KITCHEN:${args.storeId}:${stage}:${Date.now()}`,
  }).catch((e) =>
    console.warn(
      "[merchant-lifecycle] store-status sticky update failed",
      (e as Error)?.message ?? e
    )
  );
}
