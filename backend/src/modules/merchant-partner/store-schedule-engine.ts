/**
 * Store Auto Schedule Engine
 * Runs on a fixed interval (e.g. every 30s) and on cold start.
 * When Auto-open from schedule = ON:
 *   - OPEN store when current time (store TZ) is within operating hours
 *   - CLOSE store when current time is outside operating hours
 * Respects: manual_lock (block_auto_open), manual_close_until, scheduled closures.
 * All options: toggle open/close, closed for today, temp closed, manual open, scheduled off.
 *
 * Source of truth: This module and merchant-partner routes own all store timing and
 * availability logic. Tables: merchant_store_operating_hours (schedule), merchant_store_availability
 * (toggle, auto_open_from_schedule, block_auto_open, manual_close_until). Frontends (merchant app,
 * dashboard) must use backend APIs only; do not duplicate schedule or open/close logic in the frontend.
 */

import { getSql, withSqlRetry } from "../../db/client.js";

const STORE_TIMEZONE_DEFAULT = "Asia/Kolkata";

/**
 * Keeps `merchant_stores` online flags and `operational_status` aligned whenever the store is
 * considered online vs offline — any path (merchant app PATCH, Partner Site, auto schedule).
 * Dashboard / Partner GET treat OPEN only when `operational_status` is OPEN and triple is true;
 * previously PATCH only flipped booleans, so the app looked online while portal stayed CLOSED.
 */
export async function syncMerchantStoresOnlineTriple(
  sql: ReturnType<typeof getSql>,
  storeId: number,
  online: boolean,
  opts?: { parentId?: number }
): Promise<void> {
  const parentId = opts?.parentId;
  if (parentId != null && Number.isInteger(parentId) && parentId >= 1) {
    await sql`
      UPDATE merchant_stores
      SET
        is_active = ${online},
        is_accepting_orders = ${online},
        is_available = ${online},
        operational_status = CASE
          WHEN ${online} THEN 'OPEN'::store_operational_status
          ELSE 'CLOSED'::store_operational_status
        END,
        last_activity_at = NOW(),
        updated_at = NOW()
      WHERE id = ${storeId} AND parent_id = ${parentId}
    `;
  } else {
    await sql`
      UPDATE merchant_stores
      SET
        is_active = ${online},
        is_accepting_orders = ${online},
        is_available = ${online},
        operational_status = CASE
          WHEN ${online} THEN 'OPEN'::store_operational_status
          ELSE 'CLOSED'::store_operational_status
        END,
        last_activity_at = NOW(),
        updated_at = NOW()
      WHERE id = ${storeId}
    `;
  }
}
/**
 * No slot-end grace buffer: store comes ONLINE at exactly `startMin` and transitions OFFLINE
 * at exactly `endMin` (strict half-open interval `[startMin, endMin)`). Mirrors Partner Site
 * `isWithinOperatingHours` in `partnersite/src/lib/merchantStoreNextOpenIso.ts`.
 */
const DAY_NAMES = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"] as const;

/**
 * `merchant_store_operating_hours.closed_days` is a Postgres `text[]`. The backend SQL client
 * runs with `fetch_types: false` (PgBouncer transaction mode, Supabase :6543), so array columns
 * come back as RAW array-literal STRINGS like `{tuesday,monday}` — NOT JS arrays. Calling
 * `.some()`/`.map()` on that string throws `closedDays.some is not a function`, and because the
 * per-store evaluation used to run unguarded inside the tick loop, that single throw aborted the
 * WHOLE schedule tick — silently disabling auto open/close for every store with any closed day.
 *
 * Normalize any shape to a lowercase `string[]`: JS array (dev / other clients), Postgres literal
 * `{a,b}` / `{"a","b"}`, JSON `["a","b"]`, or a bare CSV. Empty / null ⇒ `[]`.
 */
export function normalizeClosedDays(raw: unknown): string[] {
  if (raw == null) return [];
  if (Array.isArray(raw)) {
    return raw.map((d) => String(d).trim().toLowerCase()).filter((d) => d.length > 0);
  }
  let s = String(raw).trim();
  if (s === "" || s === "{}" || s === "[]" || s.toLowerCase() === "null") return [];
  if (s.startsWith("{") && s.endsWith("}")) s = s.slice(1, -1);
  else if (s.startsWith("[") && s.endsWith("]")) s = s.slice(1, -1);
  return s
    .split(",")
    .map((d) => d.trim().replace(/^["']+|["']+$/g, "").toLowerCase())
    .filter((d) => d.length > 0);
}

const SCHEDULE_END_PROMPT_GRACE_MS = 5 * 60 * 1000; // X minutes fallback → AUTO OFF
const SCHEDULE_TICK_INTERVAL_MS = 30_000;
const SCHEDULE_DUE_LOOKAHEAD_MS = 45_000;

/**
 * Conditional schedule writes (W14-01 finding 2.1). The tick re-evaluates due stores every 30 s
 * and used to rewrite the same values (plus NOW() timestamps) on every evaluation: one new row
 * version on merchant_store_availability and one on merchant_stores each time, which Supabase
 * Realtime decodes and Partner Site refetches on. With this ON the cursor, the outside-hours
 * cleanup and the live-status columns are written only when a written value changes; open/close
 * decisions are unchanged. Switch: STORE_SCHEDULE_CONDITIONAL_WRITES, default OFF (the
 * unconditional writes); "on", "true" or "1" turns the conditional writes on.
 *
 * The vacation close is conditional in BOTH modes (owner decision Q-SS-2, 2026-12-31): "Last: Auto
 * closed" keeps the moment the store entered the auto-closed state and never follows the latest
 * evaluation.
 */
export function storeScheduleConditionalWritesEnabled(): boolean {
  const v = String(process.env.STORE_SCHEDULE_CONDITIONAL_WRITES ?? "").trim().toLowerCase();
  return v === "on" || v === "true" || v === "1";
}

const UPDATED_BY_SYSTEM = "system";
const UPDATED_BY_ID_SYSTEM: number | null = null;

/** Emit store_status_changed: log and insert into merchant_store_status_change. */
export async function emitStoreStatusChanged(
  sql: ReturnType<typeof getSql>,
  storeId: number,
  previousStatus: "OPEN" | "CLOSED",
  newStatus: "OPEN" | "CLOSED",
  reason: string,
  triggerType: "AUTO" | "MANUAL" | "LOCK",
  log: { info: (o: object, msg?: string) => void }
): Promise<void> {
  const timestamp = new Date().toISOString();
  log.info(
    { store_id: storeId, previous_status: previousStatus, new_status: newStatus, reason, trigger_type: triggerType, timestamp },
    "store_status_changed"
  );
  try {
    await sql`
      INSERT INTO merchant_store_status_change (store_id, previous_status, new_status, reason, trigger_type)
      VALUES (${storeId}, ${previousStatus}, ${newStatus}, ${reason}, ${triggerType})
    `;
    // Realtime fanout: LISTEN/NOTIFY channel consumed by websocket hub (multi-instance safe).
    await sql`
      SELECT pg_notify(
        'store_status_changed',
        ${JSON.stringify({
          store_id: storeId,
          previous_status: previousStatus,
          new_status: newStatus,
          reason,
          trigger_type: triggerType,
          timestamp,
        })}
      )
    `;
  } catch (e) {
    log.info({ storeId, err: e }, "store_status_change_insert_failed");
  }

  // CLOSED → OPEN: persistent ONLINE / waiting-for-orders tray (works when app is closed).
  if (previousStatus === "CLOSED" && newStatus === "OPEN") {
    try {
      const { notifyMerchantStoreOnline } = await import("../../lib/merchant-push-notify.js");
      await notifyMerchantStoreOnline(sql, storeId);
    } catch (e) {
      log.info({ storeId, err: e }, "store_online_push_failed");
    }
  }

  // OPEN → CLOSED (manual OR schedule): instant Zomato-style offline tray.
  // Same FCM tag replaces ONLINE in place — no delay, works killed/bg/open.
  if (previousStatus === "OPEN" && newStatus === "CLOSED") {
    try {
      const { notifyMerchantOutsideDeliveryTimings } = await import(
        "../../lib/merchant-push-notify.js"
      );
      await notifyMerchantOutsideDeliveryTimings(sql, storeId);
    } catch (e) {
      log.info({ storeId, err: e }, "store_out_of_timings_push_failed");
    }
  }
}

/** Ensure merchant_store_availability has a row for this store (insert default if missing). */
async function ensureAvailabilityRow(
  sql: ReturnType<typeof getSql>,
  storeId: number
): Promise<void> {
  await sql`
    INSERT INTO merchant_store_availability (
      store_id, is_available, is_accepting_orders,
      auto_open_from_schedule, block_auto_open, updated_at,
      updated_by, unavailable_reason, close_reason, last_toggle_type,
      is_manual_override, manual_override_at,
      schedule_end_prompted_at, schedule_end_prompt_expires_at,
      last_auto_action_at, auto_off_reason
    )
    VALUES (
      ${storeId},
      TRUE,
      TRUE,
      TRUE,
      FALSE,
      NOW(),
      ${UPDATED_BY_SYSTEM},
      NULL,
      NULL,
      NULL,
      FALSE,
      NULL,
      NULL,
      NULL,
      NULL,
      NULL
    )
    ON CONFLICT (store_id) DO NOTHING
  `;
}

/** 1. Schedule closed – business hours ended. Atomic full metadata update. */
async function applyScheduleClosed(
  sql: ReturnType<typeof getSql>,
  storeId: number,
  log: { info: (o: object, msg?: string) => void }
): Promise<void> {
  const nowIso = new Date().toISOString();
  // Never wipe an active manual hold / lock / vacation — race with partner/dashboard/merchant close.
  const updated = await sql`
    UPDATE merchant_store_availability
    SET
      is_available = FALSE,
      is_accepting_orders = FALSE,
      unavailable_reason = 'schedule_closed',
      close_reason = 'Scheduled hours ended',
      auto_unavailable_at = ${nowIso},
      auto_available_at = NULL,
      manual_close_until = NULL,
      is_manual_override = FALSE,
      manual_override_at = NULL,
      schedule_end_prompted_at = NULL,
      schedule_end_prompt_expires_at = NULL,
      auto_off_reason = NULL,
      last_toggle_type = 'AUTO_CLOSE',
      restriction_type = 'schedule',
      updated_by = ${UPDATED_BY_SYSTEM},
      updated_by_id = ${UPDATED_BY_ID_SYSTEM},
      last_toggled_at = ${nowIso},
      updated_at = NOW()
    WHERE store_id = ${storeId}
      AND COALESCE(block_auto_open, FALSE) = FALSE
      AND (manual_close_until IS NULL OR manual_close_until <= NOW())
      AND (
        unavailable_reason IS NULL
        OR LOWER(TRIM(unavailable_reason)) NOT IN (
          'manual_indefinite', 'forced_lock', 'manual_close', 'vacation'
        )
      )
    RETURNING store_id
  `;
  if (!updated.length) {
    log.info({ storeId, trigger: "schedule_closed_skipped_manual_hold" }, "store_auto_close_skipped");
    return;
  }
  await sql`
    INSERT INTO merchant_store_status_log (store_id, action, restriction_type, close_reason)
    VALUES (${storeId}, 'store_closed_auto', 'SCHEDULE', 'schedule_closed')
  `;
  log.info({ storeId, trigger: "schedule_closed" }, "store_auto_close");
  // emitStoreStatusChanged → notifyMerchantOutsideDeliveryTimings (instant FCM).
  await emitStoreStatusChanged(sql, storeId, "OPEN", "CLOSED", "schedule_closed", "AUTO", log);
}

/** 2. Schedule open – business hours started. Atomic full metadata update. */
async function applyScheduleOpen(
  sql: ReturnType<typeof getSql>,
  storeId: number,
  log: { info: (o: object, msg?: string) => void }
): Promise<boolean> {
  const nowIso = new Date().toISOString();
  // Atomic guard: never wipe an active manual close / lock (race with partner/dashboard POST).
  const updated = await sql`
    UPDATE merchant_store_availability
    SET
      is_available = TRUE,
      is_accepting_orders = TRUE,
      unavailable_reason = NULL,
      close_reason = NULL,
      auto_unavailable_at = NULL,
      auto_available_at = ${nowIso},
      manual_close_until = NULL,
      is_manual_override = FALSE,
      manual_override_at = NULL,
      schedule_end_prompted_at = NULL,
      schedule_end_prompt_expires_at = NULL,
      auto_off_reason = NULL,
      last_toggle_type = 'AUTO_OPEN',
      restriction_type = 'schedule',
      updated_by = ${UPDATED_BY_SYSTEM},
      updated_by_id = ${UPDATED_BY_ID_SYSTEM},
      last_toggled_at = ${nowIso},
      updated_at = NOW()
    WHERE store_id = ${storeId}
      AND COALESCE(block_auto_open, FALSE) = FALSE
      AND (manual_close_until IS NULL OR manual_close_until <= NOW())
      AND EXISTS (
        SELECT 1 FROM merchant_stores ms
        WHERE ms.id = ${storeId}
          AND ms.approval_status = 'APPROVED'
          AND ms.delisted_at IS NULL
          AND ms.deleted_at IS NULL
      )
      AND (
        unavailable_reason IS NULL
        OR LOWER(TRIM(unavailable_reason)) NOT IN ('manual_indefinite', 'forced_lock')
      )
      AND NOT (
        LOWER(TRIM(COALESCE(unavailable_reason, ''))) = 'manual_close'
        AND (manual_close_until IS NULL OR manual_close_until > NOW())
      )
    RETURNING store_id
  `;
  if (!updated.length) {
    log.info({ storeId, trigger: "schedule_open_skipped_manual_hold" }, "store_auto_open_skipped");
    return false;
  }
  await sql`
    INSERT INTO merchant_store_status_log (store_id, action, close_reason)
    VALUES (${storeId}, 'store_opened_auto', 'auto_open_triggered')
  `;
  log.info({ storeId, trigger: "schedule_open" }, "store_auto_open");
  await emitStoreStatusChanged(sql, storeId, "CLOSED", "OPEN", "schedule_open", "AUTO", log);
  return true;
}

/** 5. Forced lock – manual activation lock. Atomic full metadata update. */
async function applyForcedLock(
  sql: ReturnType<typeof getSql>,
  storeId: number,
  log: { info: (o: object, msg?: string) => void }
): Promise<void> {
  const nowIso = new Date().toISOString();
  await sql`
    UPDATE merchant_store_availability
    SET
      is_available = FALSE,
      is_accepting_orders = FALSE,
      unavailable_reason = 'forced_lock',
      close_reason = 'Store locked manually',
      auto_unavailable_at = ${nowIso},
      auto_available_at = NULL,
      manual_close_until = NULL,
      is_manual_override = FALSE,
      manual_override_at = NULL,
      schedule_end_prompted_at = NULL,
      schedule_end_prompt_expires_at = NULL,
      auto_off_reason = 'forced_lock',
      last_auto_action_at = ${nowIso},
      last_toggle_type = 'LOCK_APPLIED',
      restriction_type = 'lock',
      updated_by = ${UPDATED_BY_SYSTEM},
      updated_by_id = ${UPDATED_BY_ID_SYSTEM},
      last_toggled_at = ${nowIso},
      updated_at = NOW()
    WHERE store_id = ${storeId}
  `;
  await sql`
    INSERT INTO merchant_store_status_log (store_id, action, restriction_type, close_reason)
    VALUES (${storeId}, 'store_closed_auto', 'MANUAL_LOCK', 'manual_lock')
  `;
  log.info({ storeId, trigger: "forced_lock" }, "store_manual_close");
  await emitStoreStatusChanged(sql, storeId, "OPEN", "CLOSED", "forced_lock", "LOCK", log);
}

/** Schedule expired (no hours config). Same as schedule closed. */
async function applyScheduleExpired(
  sql: ReturnType<typeof getSql>,
  storeId: number,
  log: { info: (o: object, msg?: string) => void }
): Promise<void> {
  const nowIso = new Date().toISOString();
  const updated = await sql`
    UPDATE merchant_store_availability
    SET
      is_available = FALSE,
      is_accepting_orders = FALSE,
      unavailable_reason = 'schedule_closed',
      close_reason = 'Scheduled hours ended',
      auto_unavailable_at = ${nowIso},
      auto_available_at = NULL,
      manual_close_until = NULL,
      is_manual_override = FALSE,
      manual_override_at = NULL,
      schedule_end_prompted_at = NULL,
      schedule_end_prompt_expires_at = NULL,
      auto_off_reason = 'schedule_expired',
      last_auto_action_at = ${nowIso},
      last_toggle_type = 'AUTO_CLOSE',
      restriction_type = 'schedule',
      updated_by = ${UPDATED_BY_SYSTEM},
      updated_by_id = ${UPDATED_BY_ID_SYSTEM},
      last_toggled_at = ${nowIso},
      updated_at = NOW()
    WHERE store_id = ${storeId}
      AND COALESCE(block_auto_open, FALSE) = FALSE
      AND (manual_close_until IS NULL OR manual_close_until <= NOW())
      AND (
        unavailable_reason IS NULL
        OR LOWER(TRIM(unavailable_reason)) NOT IN (
          'manual_indefinite', 'forced_lock', 'manual_close', 'vacation'
        )
      )
    RETURNING store_id
  `;
  if (!updated.length) {
    log.info({ storeId, reason: "schedule_expired_skipped_manual_hold" }, "store_auto_close_skipped");
    return;
  }
  await sql`
    INSERT INTO merchant_store_status_log (store_id, action, restriction_type, close_reason)
    VALUES (${storeId}, 'store_closed_auto', 'SCHEDULE', 'schedule_expired')
  `;
  log.info({ storeId, reason: "schedule_expired" }, "store_auto_close");
  await emitStoreStatusChanged(sql, storeId, "OPEN", "CLOSED", "schedule_expired", "AUTO", log);
}

/** 7. Auto reopen after manual close expired. Atomic full metadata update. */
async function applyAutoReopen(
  sql: ReturnType<typeof getSql>,
  storeId: number,
  log: { info: (o: object, msg?: string) => void }
): Promise<boolean> {
  const nowIso = new Date().toISOString();
  const updated = await sql`
    UPDATE merchant_store_availability
    SET
      is_available = TRUE,
      is_accepting_orders = TRUE,
      unavailable_reason = NULL,
      close_reason = NULL,
      auto_unavailable_at = NULL,
      auto_available_at = ${nowIso},
      manual_close_until = NULL,
      is_manual_override = FALSE,
      manual_override_at = NULL,
      schedule_end_prompted_at = NULL,
      schedule_end_prompt_expires_at = NULL,
      auto_off_reason = NULL,
      last_toggle_type = 'AUTO_REOPEN',
      restriction_type = NULL,
      updated_by = ${UPDATED_BY_SYSTEM},
      updated_by_id = ${UPDATED_BY_ID_SYSTEM},
      last_toggled_at = ${nowIso},
      updated_at = NOW()
    WHERE store_id = ${storeId}
      AND COALESCE(block_auto_open, FALSE) = FALSE
      AND (manual_close_until IS NULL OR manual_close_until <= NOW())
      AND EXISTS (
        SELECT 1 FROM merchant_stores ms
        WHERE ms.id = ${storeId}
          AND ms.approval_status = 'APPROVED'
          AND ms.delisted_at IS NULL
          AND ms.deleted_at IS NULL
      )
      AND (
        unavailable_reason IS NULL
        OR LOWER(TRIM(unavailable_reason)) NOT IN ('manual_indefinite', 'forced_lock')
      )
    RETURNING store_id
  `;
  if (!updated.length) {
    log.info({ storeId, trigger: "auto_reopen_skipped_manual_hold" }, "store_auto_open_skipped");
    return false;
  }
  log.info({ storeId, trigger: "auto_reopen" }, "store_auto_open");
  await emitStoreStatusChanged(sql, storeId, "CLOSED", "OPEN", "auto_reopen", "AUTO", log);
  return true;
}

async function applyScheduleEndPromptStart(
  sql: ReturnType<typeof getSql>,
  storeId: number,
  nowIso: string
): Promise<void> {
  const expiresAtIso = new Date(Date.now() + SCHEDULE_END_PROMPT_GRACE_MS).toISOString();
  await sql`
    UPDATE merchant_store_availability
    SET schedule_end_prompted_at = ${nowIso},
        schedule_end_prompt_expires_at = ${expiresAtIso},
        updated_by = ${UPDATED_BY_SYSTEM},
        updated_by_id = ${UPDATED_BY_ID_SYSTEM},
        updated_at = NOW()
    WHERE store_id = ${storeId}
  `;
}

async function applyScheduleEndAutoOff(
  sql: ReturnType<typeof getSql>,
  storeId: number,
  log: { info: (o: object, msg?: string) => void }
): Promise<void> {
  const nowIso = new Date().toISOString();
  const updated = await sql`
    UPDATE merchant_store_availability
    SET
      is_available = FALSE,
      is_accepting_orders = FALSE,
      unavailable_reason = 'auto_off',
      close_reason = 'Auto-off after schedule end',
      auto_unavailable_at = ${nowIso},
      auto_available_at = NULL,
      manual_close_until = NULL,
      is_manual_override = FALSE,
      manual_override_at = NULL,
      schedule_end_prompted_at = NULL,
      schedule_end_prompt_expires_at = NULL,
      auto_off_reason = 'schedule_end_timeout',
      last_auto_action_at = ${nowIso},
      last_toggle_type = 'AUTO_OFF',
      restriction_type = 'schedule',
      updated_by = ${UPDATED_BY_SYSTEM},
      updated_by_id = ${UPDATED_BY_ID_SYSTEM},
      last_toggled_at = ${nowIso},
      updated_at = NOW()
    WHERE store_id = ${storeId}
      AND COALESCE(block_auto_open, FALSE) = FALSE
      AND (manual_close_until IS NULL OR manual_close_until <= NOW())
      AND (
        unavailable_reason IS NULL
        OR LOWER(TRIM(unavailable_reason)) NOT IN (
          'manual_indefinite', 'forced_lock', 'manual_close', 'vacation'
        )
      )
    RETURNING store_id
  `;
  if (!updated.length) {
    log.info({ storeId, trigger: "schedule_end_timeout_skipped_manual_hold" }, "store_auto_off_skipped");
    return;
  }
  await sql`
    INSERT INTO merchant_store_status_log (store_id, action, restriction_type, close_reason)
    VALUES (${storeId}, 'store_closed_auto', 'AUTO_OFF', 'schedule_end_timeout')
  `;
  log.info({ storeId, trigger: "schedule_end_timeout" }, "store_auto_off");
  await emitStoreStatusChanged(sql, storeId, "OPEN", "CLOSED", "schedule_end_timeout", "AUTO", log);
}

/** Parse manual_close_until to ms; invalid or null => 0. */
function parseManualCloseUntilMs(raw: Date | string | null | undefined): number {
  if (raw == null) return 0;
  try {
    let s = typeof raw === "string" ? raw.trim().replace(" ", "T") : "";
    // Normalize timezone offsets for consistent parsing:
    // - "+0530" -> "+05:30"
    // - "+00" / "+0000" -> "+00:00"
    if (s && !/[zZ]$/.test(s)) {
      s = s.replace(/([+-]\d{2})(\d{2})$/, "$1:$2");
      s = s.replace(/([+-]\d{2})$/, "$1:00");
    }
    const d = raw instanceof Date ? raw : new Date(s || String(raw));
    const ms = d.getTime();
    return Number.isFinite(ms) ? ms : 0;
  } catch {
    return 0;
  }
}

/**
 * Return true only if DB says store has no active manual hold/lock/temp-close.
 * Must match evaluateAndPersistStoreScheduleState early-returns so schedule_open
 * cannot race a partner/dashboard manual_close and flip the store back OPEN.
 */
async function hasNoActiveManualClose(
  sql: ReturnType<typeof getSql>,
  storeId: number
): Promise<boolean> {
  const rows = await sql`
    SELECT 1 FROM merchant_store_availability
    WHERE store_id = ${storeId}
      AND COALESCE(block_auto_open, FALSE) = FALSE
      AND (manual_close_until IS NULL OR manual_close_until <= NOW())
      AND (
        unavailable_reason IS NULL
        OR LOWER(TRIM(unavailable_reason)) NOT IN ('manual_indefinite', 'forced_lock')
      )
      AND NOT (
        LOWER(TRIM(COALESCE(unavailable_reason, ''))) = 'manual_close'
        AND (manual_close_until IS NULL OR manual_close_until > NOW())
      )
    LIMIT 1
  `;
  return rows.length > 0;
}

type Slot = { startMin: number; endMin: number };

function parseTimeToMinutes(t: string | null | undefined): number | null {
  if (t == null || typeof t !== "string") return null;
  const s = String(t).trim();
  const match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(s);
  if (!match) return null;
  const h = Math.min(23, Math.max(0, Number(match[1]) || 0));
  const m = Math.min(59, Math.max(0, Number(match[2]) || 0));
  const sec = match[3] != null ? Math.min(59, Math.max(0, Number(match[3]) || 0)) : 0;
  return h * 60 + m + sec / 60;
}

function getSlotsForDay(
  row: Record<string, unknown>,
  dayKey: string,
  sameForAll: boolean
): Slot[] {
  if (row[`${dayKey}_open`] !== true) return [];
  const slotDay = sameForAll ? "monday" : dayKey;
  const s1Start = parseTimeToMinutes(row[`${slotDay}_slot1_start`] as string);
  const s1End = parseTimeToMinutes(row[`${slotDay}_slot1_end`] as string);
  const s2Start = parseTimeToMinutes(row[`${slotDay}_slot2_start`] as string);
  const s2End = parseTimeToMinutes(row[`${slotDay}_slot2_end`] as string);
  const slots: Slot[] = [];
  if (s1Start != null && s1End != null && s1End > s1Start) slots.push({ startMin: s1Start, endMin: s1End });
  if (s2Start != null && s2End != null && s2End > s2Start) slots.push({ startMin: s2Start, endMin: s2End });
  return slots;
}

function normalizeTz(input: unknown): string {
  const raw = typeof input === "string" ? input.trim() : "";
  if (!raw) return STORE_TIMEZONE_DEFAULT;
  // Fallback for common bad values; keep behavior deterministic.
  if (raw.toLowerCase() === "ist") return STORE_TIMEZONE_DEFAULT;
  return raw;
}

/** Current time in store TZ: day of week (0-6) and minutes since midnight. */
function nowInStoreTz(timeZone: string = STORE_TIMEZONE_DEFAULT): { dayOfWeek: number; minutesSinceMidnight: number } {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
    // `hour12: false` alone leaves hourCycle unspecified; on this ICU build it resolves to
    // "h24" (1-24) instead of "h23" (0-23), so midnight reports hour=24 — pushing
    // minutesSinceMidnight 1440 too high for the whole 00:00-00:59 window and making every
    // schedule lookup think it's already past today's slots. Must set hourCycle alone —
    // if hour12 is also present, hour12 wins per spec and hourCycle is ignored.
    hourCycle: "h23",
  });
  const parts = formatter.formatToParts(new Date());
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? 0);
  const minute = Number(parts.find((p) => p.type === "minute")?.value ?? 0);
  const second = Number(parts.find((p) => p.type === "second")?.value ?? 0);
  const minutesSinceMidnight = hour * 60 + minute + second / 60;

  const dayFormatter = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short" });
  const dayShort = dayFormatter.format(new Date()).toLowerCase();
  const dayMap: Record<string, number> = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
  const dayOfWeek = dayMap[dayShort.slice(0, 3)] ?? 0;
  return { dayOfWeek, minutesSinceMidnight };
}

/** True if current time (IST) is within any operating slot for today. Uses grace buffer at slot end. */
/** Mid-day gap between slot1 end and slot2 start (rush-hour break). */
function isInBreakBetweenSlots(
  row: Record<string, unknown>,
  dayOfWeek: number,
  minutesSinceMidnight: number
): boolean {
  const closedDays = normalizeClosedDays(row.closed_days);
  const dayKey = DAY_NAMES[dayOfWeek];
  if (closedDays.some((d) => String(d).trim().toLowerCase() === dayKey)) return false;
  if (row[`${dayKey}_open`] !== true) return false;
  const sameForAll = row.same_for_all_days === true;
  const day = sameForAll ? "monday" : dayKey;
  const s1End = parseTimeToMinutes(row[`${day}_slot1_end`] as string);
  const s2Start = parseTimeToMinutes(row[`${day}_slot2_start`] as string);
  if (s1End == null || s2Start == null || s2Start <= s1End) return false;
  return minutesSinceMidnight >= s1End && minutesSinceMidnight < s2Start;
}

export function isBeforeFirstSlotToday(
  row: Record<string, unknown>,
  dayOfWeek: number,
  minutesSinceMidnight: number
): boolean {
  const dayKey = DAY_NAMES[dayOfWeek];
  const closedDays = normalizeClosedDays(row.closed_days);
  if (closedDays.some((d) => String(d).trim().toLowerCase() === dayKey)) return false;
  if (row[`${dayKey}_open`] !== true) return false;
  const sameForAll = row.same_for_all_days === true;
  const slots = getSlotsForDay(row, dayKey, sameForAll).sort((a, b) => a.startMin - b.startMin);
  if (slots.length === 0) return false;
  return minutesSinceMidnight < slots[0].startMin;
}

function isPastLastSlotEndToday(
  row: Record<string, unknown>,
  dayOfWeek: number,
  minutesSinceMidnight: number
): boolean {
  const dayKey = DAY_NAMES[dayOfWeek];
  const closedDays = normalizeClosedDays(row.closed_days);
  if (closedDays.some((d) => String(d).trim().toLowerCase() === dayKey)) return false;
  if (row[`${dayKey}_open`] !== true) return false;
  const sameForAll = row.same_for_all_days === true;
  const slots = getSlotsForDay(row, dayKey, sameForAll).sort((a, b) => a.startMin - b.startMin);
  if (slots.length === 0) return false;
  const last = slots[slots.length - 1];
  return minutesSinceMidnight >= last.endMin;
}

/**
 * Always returns true: the store closes IMMEDIATELY at every outside-hours boundary
 * (break, before first slot, mid-day gap, after final slot). No 5-minute end-of-day prompt.
 *
 * Matches partner-stated behaviour: "At exactly 11:00 PM → Store should automatically
 * become OFFLINE again." All slot boundaries are read from `merchant_store_operating_hours`
 * via `getSlotsForDay` — no time literals are hardcoded.
 *
 * The arguments are kept so the function signature stays symmetric with helpers it sits
 * next to and so future per-store policy can be introduced without a refactor.
 */
function shouldCloseOutsideHoursImmediately(
  _row: Record<string, unknown>,
  _dayOfWeek: number,
  _minutesSinceMidnight: number
): boolean {
  return true;
}

export function isWithinOperatingHours(
  row: Record<string, unknown>,
  dayOfWeek: number,
  minutesSinceMidnight: number
): boolean {
  const dayKey = DAY_NAMES[dayOfWeek];
  const closedDays = normalizeClosedDays(row.closed_days);
  if (closedDays.some((d) => String(d).trim().toLowerCase() === dayKey)) return false;
  if (row[`${dayKey}_open`] !== true) return false;
  const sameForAll = row.same_for_all_days === true;
  const is24 = row.is_24_hours === true;
  if (is24) return true;
  const slots = getSlotsForDay(row, dayKey, sameForAll).sort((a, b) => a.startMin - b.startMin);
  // Mid-day gap (e.g. 14:00–17:00 between slot 1 and slot 2): outside hours.
  for (let i = 0; i < slots.length - 1; i++) {
    const gapStart = slots[i].endMin;
    const gapEnd = slots[i + 1].startMin;
    if (gapEnd > gapStart && minutesSinceMidnight >= gapStart && minutesSinceMidnight < gapEnd) {
      return false;
    }
  }
  // Strict half-open interval [startMin, endMin) so the store comes ONLINE at exactly startMin
  // and transitions OFFLINE at exactly endMin (e.g. 10:00 → ONLINE, 14:00 → OFFLINE,
  // 17:00 → ONLINE, 23:00 → OFFLINE).
  for (const slot of slots) {
    if (minutesSinceMidnight >= slot.startMin && minutesSinceMidnight < slot.endMin) {
      return true;
    }
  }
  return false;
}

function minutesToTimeStr(min: number): string {
  const h = Math.floor(min / 60) % 24;
  const m = Math.floor(min % 60);
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

export type NextOpenClose = {
  next_open_time: string | null;
  next_close_time: string | null;
};

/** Get next open/close times in store TZ for API (e.g. "14:30", "23:59"). */
export function getNextOpenClose(
  row: Record<string, unknown>,
  dayOfWeek: number,
  minutesSinceMidnight: number
): NextOpenClose {
  const out: NextOpenClose = { next_open_time: null, next_close_time: null };
  if (row.is_24_hours === true) return out;
  const closedDays = normalizeClosedDays(row.closed_days);
  const dayKey = DAY_NAMES[dayOfWeek];
  if (closedDays.some((d) => String(d).toLowerCase() === dayKey)) {
    const sameForAll = row.same_for_all_days === true;
    const slots = getSlotsForDay(row, sameForAll ? "monday" : dayKey, sameForAll);
    const first = slots.sort((a, b) => a.startMin - b.startMin)[0];
    if (first) out.next_open_time = minutesToTimeStr(first.startMin);
    return out;
  }
  const sameForAll = row.same_for_all_days === true;
  const slots = getSlotsForDay(row, dayKey, sameForAll).sort((a, b) => a.startMin - b.startMin);
  let withinSlot: Slot | null = null;
  for (const slot of slots) {
    if (minutesSinceMidnight >= slot.startMin && minutesSinceMidnight < slot.endMin) {
      withinSlot = slot;
      break;
    }
  }
  if (withinSlot) {
    out.next_close_time = minutesToTimeStr(withinSlot.endMin);
    return out;
  }
  for (const slot of slots) {
    if (slot.startMin > minutesSinceMidnight) {
      out.next_open_time = minutesToTimeStr(slot.startMin);
      return out;
    }
  }
  if (slots.length > 0) out.next_open_time = minutesToTimeStr(slots[0].startMin);
  return out;
}

/** Get next open moment as ISO string (IST), skipping closed days. Returns null if 24h or no slots. */
export function getNextOpenIso(
  row: Record<string, unknown>,
  dayOfWeek: number,
  minutesSinceMidnight: number,
  refDate: Date
): string | null {
  if (row.is_24_hours === true) return null;
  const closedDays = normalizeClosedDays(row.closed_days);
  const sameForAll = row.same_for_all_days === true;
  const formatIstDate = (d: Date) => {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: STORE_TIMEZONE_DEFAULT,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(d);
    const y = parts.find((p) => p.type === "year")?.value ?? "0";
    const mo = parts.find((p) => p.type === "month")?.value ?? "01";
    const day = parts.find((p) => p.type === "day")?.value ?? "01";
    return { y, m: mo.padStart(2, "0"), d: day.padStart(2, "0") };
  };
  const addDaysInIst = (dateStr: string, days: number): string => {
    const d = new Date(dateStr + "T00:00:00+05:30");
    d.setTime(d.getTime() + days * 86400 * 1000);
    const p = formatIstDate(d);
    return `${p.y}-${p.m}-${p.d}`;
  };
  const refIst = formatIstDate(refDate);
  const todayStr = `${refIst.y}-${refIst.m}-${refIst.d}`;

  for (let dayOffset = 0; dayOffset <= 7; dayOffset++) {
    const checkDay = (dayOfWeek + dayOffset) % 7;
    const dayKey = DAY_NAMES[checkDay];
    if (closedDays.some((d) => String(d).toLowerCase() === dayKey)) continue;
    const slots = getSlotsForDay(row, dayKey, sameForAll).sort((a, b) => a.startMin - b.startMin);
    if (slots.length === 0) continue;
    const firstStart = slots[0].startMin;

    if (dayOffset === 0) {
      // Already inside a slot → caller must not jump to tomorrow's first open.
      const withinNow = slots.some(
        (s) => minutesSinceMidnight >= s.startMin && minutesSinceMidnight < s.endMin
      );
      if (withinNow) return null;

      const hasLaterSlotToday = slots.some((s) => s.startMin > minutesSinceMidnight);
      if (hasLaterSlotToday) {
        const slot = slots.find((s) => s.startMin > minutesSinceMidnight)!;
        const timeStr = minutesToTimeStr(slot.startMin);
        const isoInIst = `${todayStr}T${timeStr}:00+05:30`;
        const dt = new Date(isoInIst);
        return Number.isNaN(dt.getTime()) ? null : dt.toISOString();
      }
      continue;
    }

    const dateStr = addDaysInIst(todayStr, dayOffset);
    const timeStr = minutesToTimeStr(firstStart);
    const isoInIst = `${dateStr}T${timeStr}:00+05:30`;
    const dt = new Date(isoInIst);
    return Number.isNaN(dt.getTime()) ? null : dt.toISOString();
  }
  return null;
}

/**
 * Legacy "close for the day" stored as end-of-day IST on the same calendar day as `ref`.
 * In that case countdown should target the next real opening from schedule, not the EOD timestamp.
 */
export function isLikelyLegacyEndOfDayIstClose(untilIso: string, ref: Date): boolean {
  const until = new Date(untilIso);
  if (Number.isNaN(until.getTime())) return false;
  const dFmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: STORE_TIMEZONE_DEFAULT,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const tFmt = new Intl.DateTimeFormat("en-GB", {
    timeZone: STORE_TIMEZONE_DEFAULT,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const du = dFmt.format(until);
  const dr = dFmt.format(ref);
  if (du !== dr) return false;
  const tp = tFmt.formatToParts(until);
  const hh = Number(tp.find((p) => p.type === "hour")?.value ?? 0);
  const mm = Number(tp.find((p) => p.type === "minute")?.value ?? 0);
  return hh > 23 || (hh === 23 && mm >= 59);
}

/**
 * First opening moment on a future IST calendar day only (never a slot later "today").
 * Used for "Close for today" so merchants do not see reopen at today's next slot (e.g. 11:30 same day).
 */
export function getNextOpenIsoAfterIstCalendarDay(
  row: Record<string, unknown>,
  dayOfWeek: number,
  refDate: Date
): string | null {
  if (row.is_24_hours === true) return null;
  const closedDays = normalizeClosedDays(row.closed_days);
  const sameForAll = row.same_for_all_days === true;
  const formatIstDate = (d: Date) => {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: STORE_TIMEZONE_DEFAULT,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(d);
    const y = parts.find((p) => p.type === "year")?.value ?? "0";
    const mo = parts.find((p) => p.type === "month")?.value ?? "01";
    const day = parts.find((p) => p.type === "day")?.value ?? "01";
    return { y, m: mo.padStart(2, "0"), d: day.padStart(2, "0") };
  };
  const addDaysInIst = (dateStr: string, days: number): string => {
    const d = new Date(dateStr + "T00:00:00+05:30");
    d.setTime(d.getTime() + days * 86400 * 1000);
    const p = formatIstDate(d);
    return `${p.y}-${p.m}-${p.d}`;
  };
  const refIst = formatIstDate(refDate);
  const todayStr = `${refIst.y}-${refIst.m}-${refIst.d}`;

  for (let dayOffset = 1; dayOffset <= 7; dayOffset++) {
    const checkDay = (dayOfWeek + dayOffset) % 7;
    const dayKey = DAY_NAMES[checkDay];
    if (closedDays.some((d) => String(d).toLowerCase() === dayKey)) continue;
    const slots = getSlotsForDay(row, dayKey, sameForAll).sort((a, b) => a.startMin - b.startMin);
    if (slots.length === 0) continue;
    const firstStart = slots[0].startMin;
    const dateStr = addDaysInIst(todayStr, dayOffset);
    const timeStr = minutesToTimeStr(firstStart);
    const isoInIst = `${dateStr}T${timeStr}:00+05:30`;
    const dt = new Date(isoInIst);
    return Number.isNaN(dt.getTime()) ? null : dt.toISOString();
  }
  return null;
}

/** Next open day (skip closed days) at 00:00 IST as ISO. For fallback when getNextOpenIso returns null. */
export function getNextOpenDayStartIso(
  row: Record<string, unknown>,
  dayOfWeek: number,
  refDate: Date
): string | null {
  if (row.is_24_hours === true) return null;
  const closedDays = normalizeClosedDays(row.closed_days);
  const formatIstDate = (d: Date) => {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: STORE_TIMEZONE_DEFAULT,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(d);
    const y = parts.find((p) => p.type === "year")?.value ?? "0";
    const mo = parts.find((p) => p.type === "month")?.value ?? "01";
    const day = parts.find((p) => p.type === "day")?.value ?? "01";
    return { y, m: mo.padStart(2, "0"), d: day.padStart(2, "0") };
  };
  const refIst = formatIstDate(refDate);
  const todayStr = `${refIst.y}-${refIst.m}-${refIst.d}`;
  const addDays = (dateStr: string, days: number): string => {
    const d = new Date(dateStr + "T00:00:00+05:30");
    d.setTime(d.getTime() + days * 86400 * 1000);
    const p = formatIstDate(d);
    return `${p.y}-${p.m}-${p.d}`;
  };
  for (let dayOffset = 1; dayOffset <= 7; dayOffset++) {
    const checkDay = (dayOfWeek + dayOffset) % 7;
    const dayKey = DAY_NAMES[checkDay];
    if (closedDays.some((d) => String(d).toLowerCase() === dayKey)) continue;
    const dateStr = addDays(todayStr, dayOffset);
    const isoInIst = `${dateStr}T00:00:00+05:30`;
    const dt = new Date(isoInIst);
    return Number.isNaN(dt.getTime()) ? null : dt.toISOString();
  }
  return null;
}

function toIsoOrNull(value: unknown): string | null {
  if (value == null) return null;
  const d = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

async function updateStoreScheduleCursor(
  sql: ReturnType<typeof getSql>,
  storeId: number,
  input: {
    statusReasonCode: string;
    nextScheduleTransitionAt: string | null;
    /**
     * True when nextScheduleTransitionAt is the "re-check in 6 h" fallback (now + 6 h), not a
     * schedule boundary. That value moves on every evaluation, so an equal-value check alone
     * would still write each time a store is re-selected.
     */
    nextIsHeuristic?: boolean;
  }
): Promise<void> {
  const conditional = storeScheduleConditionalWritesEnabled();
  const heuristic = input.nextIsHeuristic === true;
  // Conditional (default): write only when the reason code or the cursor changes. A heuristic
  // cursor already stored is kept while it is still beyond the due lookahead and not later than
  // the new value: the store is then re-evaluated no later than the unconditional write would
  // schedule it, and that evaluation writes the fresh value. last_schedule_evaluated_at is read
  // nowhere, so it now records the last evaluation that changed the cursor.
  await sql`
    UPDATE merchant_store_availability
    SET
      status_reason_code = ${input.statusReasonCode},
      last_schedule_evaluated_at = NOW(),
      next_schedule_transition_at = ${input.nextScheduleTransitionAt}::timestamptz,
      updated_at = NOW()
    WHERE store_id = ${storeId}
      AND (
        NOT ${conditional}::boolean
        OR status_reason_code IS DISTINCT FROM ${input.statusReasonCode}::text
        OR (
          next_schedule_transition_at IS DISTINCT FROM ${input.nextScheduleTransitionAt}::timestamptz
          AND NOT COALESCE(
            ${heuristic}::boolean
              AND next_schedule_transition_at > NOW() + make_interval(secs => ${SCHEDULE_DUE_LOOKAHEAD_MS / 1000}::int)
              AND next_schedule_transition_at <= ${input.nextScheduleTransitionAt}::timestamptz,
            FALSE
          )
        )
      )
  `;
}

export function resolveNextSlotTransitionIso(
  hoursRow: Record<string, unknown> | undefined,
  dayOfWeek: number,
  minutesSinceMidnight: number,
  refDate: Date
): string | null {
  if (!hoursRow) return null;
  const next = getNextOpenClose(hoursRow, dayOfWeek, minutesSinceMidnight);
  if (next.next_close_time) {
    const ist = new Intl.DateTimeFormat("en-CA", {
      timeZone: STORE_TIMEZONE_DEFAULT,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(refDate);
    const y = ist.find((p) => p.type === "year")?.value ?? "1970";
    const m = ist.find((p) => p.type === "month")?.value ?? "01";
    const d = ist.find((p) => p.type === "day")?.value ?? "01";
    return toIsoOrNull(`${y}-${m}-${d}T${next.next_close_time}:00+05:30`);
  }
  return (
    getNextOpenIso(hoursRow, dayOfWeek, minutesSinceMidnight, refDate) ??
    getNextOpenDayStartIso(hoursRow, dayOfWeek, refDate)
  );
}

export { nowInStoreTz };

type StoreRow = {
  store_id: number;
  timezone?: string | null;
  operational_status?: string | null;
  approval_status?: string | null;
  delisted_at?: Date | string | null;
  /** `merchant_stores.is_available` (distinct from joined `msa.is_available` → `StoreRow.is_available`) */
  ms_is_available?: boolean | null;
  is_accepting_orders: boolean | null;
  is_active: boolean | null;
  auto_open_from_schedule: boolean | null;
  block_auto_open: boolean | null;
  manual_close_until: Date | string | null;
  unavailable_reason?: string | null;
  restriction_type?: string | null;
  is_available: boolean | null;
  avail_accepting: boolean | null;
  is_manual_override: boolean | null;
  schedule_end_prompt_expires_at: Date | string | null;
};

type MerchantStoresOnlineRow = {
  operational_status?: string | null;
  is_accepting_orders?: boolean | null;
  is_available?: boolean | null;
  is_active?: boolean | null;
};

/** True when merchant_stores still advertises an online surface (any gate flag or OPEN). */
export function merchantStoresRowHasStaleOnlineFlags(row: MerchantStoresOnlineRow): boolean {
  return (
    String(row.operational_status ?? "").trim().toUpperCase() === "OPEN" ||
    row.is_accepting_orders === true ||
    row.is_available === true
  );
}

/** Schedule phase / vacation means the store must not surface as online. */
export function schedulePhaseImpliesSurfaceClosed(
  phase: "OFF_DAY" | "WITHIN_SLOT" | "OUTSIDE_HOURS" | "NO_HOURS",
  activeClosureEndAtIso: string | null
): boolean {
  return phase !== "WITHIN_SLOT" || activeClosureEndAtIso != null;
}

/**
 * Repair drift: UI + live_schedule_phase say closed but merchant_stores (and optionally
 * availability) still show online. Runs on every tick write so stores are fixed even
 * when next_schedule_transition_at is far in the future.
 */
async function reconcileOfflineWhenScheduleClosed(
  sql: ReturnType<typeof getSql>,
  storeId: number,
  phase: "OFF_DAY" | "WITHIN_SLOT" | "OUTSIDE_HOURS" | "NO_HOURS",
  activeClosureEndAtIso: string | null,
  storeRow: MerchantStoresOnlineRow
): Promise<void> {
  if (!schedulePhaseImpliesSurfaceClosed(phase, activeClosureEndAtIso)) return;

  if (merchantStoresRowHasStaleOnlineFlags(storeRow)) {
    await syncMerchantStoresOnlineTriple(sql, storeId, false);
    storeRow.operational_status = "CLOSED";
    storeRow.is_active = false;
    storeRow.is_accepting_orders = false;
    storeRow.is_available = false;
  }

  await sql`
    UPDATE merchant_store_availability
    SET
      is_available = FALSE,
      is_accepting_orders = FALSE,
      unavailable_reason = CASE
        WHEN unavailable_reason IS NULL OR TRIM(unavailable_reason) = '' THEN 'schedule_closed'
        ELSE unavailable_reason
      END,
      close_reason = COALESCE(NULLIF(TRIM(close_reason), ''), 'Outside operating hours'),
      restriction_type = COALESCE(NULLIF(TRIM(restriction_type), ''), 'schedule'),
      last_toggle_type = COALESCE(NULLIF(TRIM(last_toggle_type), ''), 'AUTO_CLOSE'),
      updated_at = NOW()
    WHERE store_id = ${storeId}
      AND (is_available = TRUE OR is_accepting_orders = TRUE)
      AND COALESCE(block_auto_open, FALSE) = FALSE
      AND (manual_close_until IS NULL OR manual_close_until <= NOW())
      AND (
        unavailable_reason IS NULL
        OR unavailable_reason NOT IN (
          'manual_indefinite', 'forced_lock', 'vacation', 'manual_close'
        )
      )
  `;
}

/** When `operational_status` is already CLOSED but an orphan boolean stayed TRUE, strict `currentlyOpen` misses — still run close/repair. */
function storeRowShowsStaleOnlineSignals(store: StoreRow): boolean {
  // Do NOT treat `is_active` alone as online — it is part of the online triple when closing,
  // but historical rows / partial writes can leave is_active=true while the store is CLOSED.
  // Using it alone made shouldForceScheduleClose almost always true and let schedule_closed
  // race-wipe active manual_close_until.
  return (
    String(store.operational_status ?? "").trim().toUpperCase() === "OPEN" ||
    store.is_accepting_orders === true ||
    store.ms_is_available === true
  );
}

function shouldForceScheduleClose(currentlyOpen: boolean, store: StoreRow): boolean {
  return currentlyOpen || storeRowShowsStaleOnlineSignals(store);
}

type ScheduleEvalContext = {
  now: Date;
  hoursRow?: Record<string, unknown>;
  rushActive: boolean;
  activeClosureEndAtIso: string | null;
  upcomingClosureStartAtIso: string | null;
};

async function evaluateAndPersistStoreScheduleState(
  sql: ReturnType<typeof getSql>,
  store: StoreRow,
  ctx: ScheduleEvalContext,
  log: { info: (o: object, msg?: string) => void; error: (o: object, msg?: string) => void }
): Promise<void> {
  const storeId = Number(store.store_id); // bigint id may arrive as a string under the SQL client
  const now = ctx.now;
  const { dayOfWeek, minutesSinceMidnight } = nowInStoreTz(normalizeTz((store as any).timezone));
  const hoursRow = ctx.hoursRow;
  const autoOpen = store.auto_open_from_schedule !== false;
  const blockAutoOpen = store.block_auto_open === true;
  const manualCloseUntilMs = parseManualCloseUntilMs(store.manual_close_until);
  const nowMs = now.getTime();
  const isManualCloseActive = manualCloseUntilMs > 0 && nowMs < manualCloseUntilMs;
  const unavailableReasonNorm =
    store.unavailable_reason != null && String(store.unavailable_reason).trim() !== ""
      ? String(store.unavailable_reason).trim().toLowerCase()
      : "";
  const isManualIndefinite = unavailableReasonNorm === "manual_indefinite";
  // Partnersite/dashboard can stamp manual_close with null until (hold until merchant opens).
  const isOrphanManualClose =
    unavailableReasonNorm === "manual_close" && !(manualCloseUntilMs > 0);
  const isManualOverride = store.is_manual_override === true;
  const promptExpiresMs = parseManualCloseUntilMs(store.schedule_end_prompt_expires_at);
  const currentlyOpen =
    store.is_accepting_orders === true &&
    store.avail_accepting !== false &&
    store.is_available !== false &&
    (store.is_active !== false);
  const approval = String(store.approval_status ?? "").toUpperCase();
  const isDelisted = approval === "DELISTED" || (store.delisted_at != null && String(store.delisted_at).trim() !== "");
  if (isDelisted) {
    if (shouldForceScheduleClose(currentlyOpen, store)) {
      await syncMerchantStoresOnlineTriple(sql, storeId, false);
    }
    await sql`
      UPDATE merchant_store_availability
      SET
        is_available = FALSE,
        is_accepting_orders = FALSE,
        unavailable_reason = COALESCE(NULLIF(TRIM(unavailable_reason), ''), 'delisted'),
        close_reason = COALESCE(NULLIF(TRIM(close_reason), ''), 'Store delisted'),
        restriction_type = COALESCE(NULLIF(TRIM(restriction_type), ''), 'DELISTED'),
        updated_at = NOW()
      WHERE store_id = ${storeId}
        AND (is_available = TRUE OR is_accepting_orders = TRUE)
    `;
    return;
  }
  let statusReasonCode = "schedule_evaluated";
  let nextScheduleTransitionAt: string | null = null;
  let nextIsHeuristic = false;

  let withinHours = false;
  let isTodayScheduledClosed = false;
  if (hoursRow) {
    const dayKey = DAY_NAMES[dayOfWeek];
    const closedDays = normalizeClosedDays(hoursRow.closed_days);
    if (closedDays.some((d) => String(d).trim().toLowerCase() === dayKey)) {
      isTodayScheduledClosed = true;
    } else if (hoursRow[`${dayKey}_open`] !== true) {
      isTodayScheduledClosed = true;
    }
    withinHours = isTodayScheduledClosed
      ? false
      : isWithinOperatingHours(hoursRow, dayOfWeek, minutesSinceMidnight);
  }

  try {
    if (ctx.activeClosureEndAtIso) {
      statusReasonCode = "vacation_active";
      nextScheduleTransitionAt = ctx.activeClosureEndAtIso;
      if (shouldForceScheduleClose(currentlyOpen, store)) {
        await syncMerchantStoresOnlineTriple(sql, storeId, false);
      }
      await sql`
        UPDATE merchant_store_availability
        SET
          is_available = FALSE,
          is_accepting_orders = FALSE,
          unavailable_reason = 'vacation',
          close_reason = 'Vacation mode active',
          manual_close_until = ${ctx.activeClosureEndAtIso},
          restriction_type = 'VACATION',
          is_manual_override = FALSE,
          manual_override_at = NULL,
          schedule_end_prompted_at = NULL,
          schedule_end_prompt_expires_at = NULL,
          updated_by = ${UPDATED_BY_SYSTEM},
          updated_by_id = ${UPDATED_BY_ID_SYSTEM},
          last_toggle_type = 'AUTO_CLOSE',
          last_toggled_at = ${new Date().toISOString()},
          updated_at = NOW()
        WHERE store_id = ${storeId}
          -- Always conditional (both STORE_SCHEDULE_CONDITIONAL_WRITES modes): re-applying an
          -- identical vacation close is not a toggle, so last_toggled_at ("Last: Auto closed")
          -- keeps the moment the vacation close was applied instead of following every evaluation.
          AND (
            is_available IS DISTINCT FROM FALSE
            OR is_accepting_orders IS DISTINCT FROM FALSE
            OR unavailable_reason IS DISTINCT FROM 'vacation'
            OR close_reason IS DISTINCT FROM 'Vacation mode active'
            OR manual_close_until IS DISTINCT FROM ${ctx.activeClosureEndAtIso}::timestamptz
            OR restriction_type IS DISTINCT FROM 'VACATION'
            OR is_manual_override IS DISTINCT FROM FALSE
            OR manual_override_at IS NOT NULL
            OR schedule_end_prompted_at IS NOT NULL
            OR schedule_end_prompt_expires_at IS NOT NULL
            OR updated_by IS DISTINCT FROM ${UPDATED_BY_SYSTEM}::text
            OR updated_by_id IS DISTINCT FROM ${UPDATED_BY_ID_SYSTEM}::int
            OR last_toggle_type IS DISTINCT FROM 'AUTO_CLOSE'
          )
      `;
      return;
    }

    if (!hoursRow) {
      statusReasonCode = "no_operating_hours";
      nextScheduleTransitionAt = toIsoOrNull(new Date(now.getTime() + 6 * 60 * 60 * 1000));
      nextIsHeuristic = true;
      if (shouldForceScheduleClose(currentlyOpen, store) && autoOpen) {
        await syncMerchantStoresOnlineTriple(sql, storeId, false);
        await applyScheduleExpired(sql, storeId, log);
      }
      return;
    }

    // Manual hold / activation lock must win over off-day + outside-hours schedule close.
    // Off-day used to run first and call applyScheduleClosed which cleared manual_close_until.
    if (blockAutoOpen) {
      statusReasonCode = "block_auto_open";
      nextScheduleTransitionAt = toIsoOrNull(new Date(now.getTime() + 6 * 60 * 60 * 1000));
      nextIsHeuristic = true;
      if (shouldForceScheduleClose(currentlyOpen, store)) {
        await syncMerchantStoresOnlineTriple(sql, storeId, false);
        await applyForcedLock(sql, storeId, log);
      }
      return;
    }

    if (isManualCloseActive || isManualIndefinite || isOrphanManualClose) {
      statusReasonCode = isManualIndefinite || isOrphanManualClose ? "manual_indefinite" : "manual_close_active";
      nextScheduleTransitionAt = isManualCloseActive
        ? toIsoOrNull(store.manual_close_until)
        : toIsoOrNull(new Date(now.getTime() + 6 * 60 * 60 * 1000));
      nextIsHeuristic = !isManualCloseActive;
      if (shouldForceScheduleClose(currentlyOpen, store)) {
        await syncMerchantStoresOnlineTriple(sql, storeId, false);
      }
      return;
    }

    if (isTodayScheduledClosed && shouldForceScheduleClose(currentlyOpen, store)) {
      statusReasonCode = "off_day_or_schedule_closed";
      await syncMerchantStoresOnlineTriple(sql, storeId, false);
      await applyScheduleClosed(sql, storeId, log);
      return;
    }

    if (!autoOpen) {
      statusReasonCode = "auto_open_disabled";
      nextScheduleTransitionAt = toIsoOrNull(new Date(now.getTime() + 6 * 60 * 60 * 1000));
      nextIsHeuristic = true;
      if (withinHours && !currentlyOpen) {
        try {
          const { notifyMerchantGoOnlinePrompt } = await import("../../lib/merchant-push-notify.js");
          await notifyMerchantGoOnlinePrompt(sql, storeId);
        } catch (e) {
          log.info({ storeId, err: e }, "go_online_push_failed");
        }
      }
      if (!withinHours && shouldForceScheduleClose(currentlyOpen, store)) {
        await syncMerchantStoresOnlineTriple(sql, storeId, false);
        await applyScheduleClosed(sql, storeId, log);
      }
      return;
    }

    if (withinHours) {
      if (!currentlyOpen) {
        const safeToOpen = await hasNoActiveManualClose(sql, storeId);
        if (!safeToOpen) {
          statusReasonCode = "manual_close_guard";
          return;
        }
        const manualCloseJustExpired = manualCloseUntilMs > 0 && nowMs >= manualCloseUntilMs;
        // Apply availability first (atomic manual-hold WHERE). Only then flip merchant_stores.
        const opened = manualCloseJustExpired
          ? await applyAutoReopen(sql, storeId, log)
          : await applyScheduleOpen(sql, storeId, log);
        if (!opened) {
          statusReasonCode = "manual_close_guard";
          return;
        }
        await syncMerchantStoresOnlineTriple(sql, storeId, true);
        statusReasonCode = manualCloseJustExpired ? "auto_reopen_after_manual" : "schedule_open";
      } else {
        statusReasonCode = "within_hours_open";
      }
      return;
    }

    if (shouldForceScheduleClose(currentlyOpen, store)) {
      if (isManualOverride && !isBeforeFirstSlotToday(hoursRow, dayOfWeek, minutesSinceMidnight)) {
        if (storeRowShowsStaleOnlineSignals(store)) {
          await syncMerchantStoresOnlineTriple(sql, storeId, false);
        }
        statusReasonCode = "manual_override_outside_hours";
        return;
      }
      if (ctx.rushActive) {
        statusReasonCode = "rush_window_holds_open";
        return;
      }

      if (shouldCloseOutsideHoursImmediately(hoursRow, dayOfWeek, minutesSinceMidnight)) {
        await syncMerchantStoresOnlineTriple(sql, storeId, false);
        await applyScheduleClosed(sql, storeId, log);
        statusReasonCode = "outside_hours_closed";
        return;
      }

      if (!promptExpiresMs) {
        const nowIso = new Date().toISOString();
        await applyScheduleEndPromptStart(sql, storeId, nowIso);
        statusReasonCode = "schedule_end_prompt";
        nextScheduleTransitionAt = toIsoOrNull(new Date(now.getTime() + SCHEDULE_END_PROMPT_GRACE_MS));
        return;
      }
      if (nowMs < promptExpiresMs) {
        statusReasonCode = "schedule_end_prompt_wait";
        return;
      }

      await syncMerchantStoresOnlineTriple(sql, storeId, false);
      await applyScheduleEndAutoOff(sql, storeId, log);
      statusReasonCode = "schedule_end_auto_off";
      return;
    }

    await sql`
      UPDATE merchant_store_availability
      SET manual_close_until = NULL,
          close_reason = NULL,
          unavailable_reason = NULL,
          -- An automatic close keeps its marker, so "Last: Auto closed" (with the time the store
          -- entered that state) stays instead of turning into "Closed by <last manual actor>".
          last_toggle_type = CASE
            WHEN UPPER(COALESCE(last_toggle_type, '')) IN ('AUTO_CLOSE', 'AUTO_OFF') THEN last_toggle_type
            ELSE NULL
          END,
          schedule_end_prompted_at = NULL,
          schedule_end_prompt_expires_at = NULL,
          updated_at = NOW()
      WHERE store_id = ${storeId}
        AND (manual_close_until IS NULL OR manual_close_until < NOW())
        -- Conditional (default): only when one of the cleared columns still holds a value.
        AND (
          NOT ${storeScheduleConditionalWritesEnabled()}::boolean
          OR manual_close_until IS NOT NULL
          OR close_reason IS NOT NULL
          OR unavailable_reason IS NOT NULL
          OR (last_toggle_type IS NOT NULL AND UPPER(last_toggle_type) NOT IN ('AUTO_CLOSE', 'AUTO_OFF'))
          OR schedule_end_prompted_at IS NOT NULL
          OR schedule_end_prompt_expires_at IS NOT NULL
        )
    `;
    statusReasonCode = "schedule_closed_cleanup";
  } catch (e) {
    log.error({ storeId, err: e }, "store_schedule_tick_update_failed");
  } finally {
    if (!nextScheduleTransitionAt) {
      nextScheduleTransitionAt = resolveNextSlotTransitionIso(
        hoursRow,
        dayOfWeek,
        minutesSinceMidnight,
        now
      );
    }
    if (ctx.upcomingClosureStartAtIso) {
      if (!nextScheduleTransitionAt || new Date(ctx.upcomingClosureStartAtIso).getTime() < new Date(nextScheduleTransitionAt).getTime()) {
        nextScheduleTransitionAt = ctx.upcomingClosureStartAtIso;
        nextIsHeuristic = false;
      }
    }
    if (!nextScheduleTransitionAt && autoOpen !== true) {
      nextScheduleTransitionAt = toIsoOrNull(new Date(now.getTime() + 6 * 60 * 60 * 1000));
      nextIsHeuristic = true;
    }
    await updateStoreScheduleCursor(sql, storeId, {
      statusReasonCode,
      nextScheduleTransitionAt,
      nextIsHeuristic,
    });
  }
}

export async function runStoreScheduleTick(log: { info: (o: object, msg?: string) => void; error: (o: object, msg?: string) => void }): Promise<void> {
  try {
    await withSqlRetry(async () => {
      await runStoreScheduleTickOnce(log);
    });
  } catch (err) {
    log.error({ err }, "store_schedule_tick_failed");
  }
}

async function runStoreScheduleTickOnce(
  log: { info: (o: object, msg?: string) => void; error: (o: object, msg?: string) => void }
): Promise<void> {
  const sql = getSql();
  try {
    const now = new Date();
    const dueCutoff = new Date(now.getTime() + SCHEDULE_DUE_LOOKAHEAD_MS).toISOString();

  const storeRows = await sql`
      SELECT
        ms.id AS store_id,
        ms.operational_status,
        ms.approval_status,
        ms.delisted_at,
        ms.is_accepting_orders,
        ms.is_active,
        ms.is_available AS ms_is_available,
        msa.auto_open_from_schedule,
        msa.block_auto_open,
        msa.manual_close_until,
        msa.unavailable_reason,
        msa.restriction_type,
        msa.is_available,
        msa.is_accepting_orders AS avail_accepting,
        msa.is_manual_override,
        msa.schedule_end_prompt_expires_at
      FROM merchant_stores ms
      LEFT JOIN merchant_store_availability msa ON msa.store_id = ms.id
      WHERE ms.deleted_at IS NULL
        AND (
          msa.store_id IS NULL
          OR
          msa.next_schedule_transition_at IS NULL
          OR msa.next_schedule_transition_at <= ${dueCutoff}::timestamptz
          OR (msa.manual_close_until IS NOT NULL AND msa.manual_close_until <= ${dueCutoff}::timestamptz)
          OR (msa.schedule_end_prompt_expires_at IS NOT NULL AND msa.schedule_end_prompt_expires_at <= ${dueCutoff}::timestamptz)
          -- Backfill rows that don't yet have a live-status row written.
          -- This handles brand-new columns (migration 0381) and new stores.
          OR ms.live_status_updated_at IS NULL
          -- Re-evaluate when schedule says closed but merchant_stores still shows online.
          OR (
            ms.live_schedule_phase IN ('OUTSIDE_HOURS', 'OFF_DAY', 'NO_HOURS')
            AND (
              COALESCE(ms.is_active, FALSE) = TRUE
              OR COALESCE(ms.is_accepting_orders, FALSE) = TRUE
              OR COALESCE(ms.is_available, FALSE) = TRUE
              OR ms.operational_status = 'OPEN'::store_operational_status
            )
          )
        )
      ORDER BY msa.next_schedule_transition_at ASC NULLS FIRST
      LIMIT 500
    `;

    // merchant_stores.id is bigint; the SQL client (fetch_types:false, PgBouncer mode)
    // returns bigint as a STRING ("77"). Coerce to Number so Number.isInteger passes
    // and the numeric-keyed maps below (hoursByStore, rushActiveStoreIds, …) match.
    // Without this every store was `continue`d and the interval tick did nothing.
    const storeIds = [
      ...new Set(
        (storeRows as unknown as StoreRow[])
          .map((s) => Number(s.store_id))
          .filter((id) => Number.isInteger(id) && id > 0)
      ),
    ];
    const hoursRows =
      storeIds.length === 0
        ? []
        : await sql`
            SELECT * FROM merchant_store_operating_hours
            WHERE store_id IN ${sql(storeIds)}
          `;
    const hoursByStore = new Map<number, Record<string, unknown>>();
    for (const r of hoursRows as Record<string, unknown>[]) {
      const sid = Number((r as any).store_id);
      if (Number.isFinite(sid)) hoursByStore.set(sid, r);
    }

    const rushRows =
      storeIds.length === 0
        ? []
        : await sql`
            SELECT store_id
            FROM merchant_store_rush_windows
            WHERE store_id IN ${sql(storeIds)}
              AND is_active = TRUE
              AND ends_at > NOW()
          `;
    const rushActiveStoreIds = new Set<number>(
      (rushRows as unknown as Array<{ store_id: number | string }>).map((r) => Number((r as any).store_id)).filter((n) => Number.isFinite(n))
    );

    const closureRows =
      storeIds.length === 0
        ? []
        : await sql`
            SELECT store_id, starts_at, ends_at
            FROM merchant_store_scheduled_closures
            WHERE store_id IN ${sql(storeIds)}
              AND status IN ('scheduled', 'active')
              AND ends_at > NOW()
          `;
    const activeClosureEndByStore = new Map<number, string>();
    const upcomingClosureStartByStore = new Map<number, string>();
    for (const r of closureRows as unknown as Array<{ store_id: number | string; starts_at: Date | string; ends_at: Date | string }>) {
      const sid = Number((r as any).store_id);
      if (!Number.isFinite(sid)) continue;
      const startsAt = new Date(r.starts_at instanceof Date ? r.starts_at.toISOString() : String(r.starts_at));
      const endsAt = new Date(r.ends_at instanceof Date ? r.ends_at.toISOString() : String(r.ends_at));
      if (!Number.isNaN(startsAt.getTime()) && startsAt.getTime() > now.getTime()) {
        const iso = startsAt.toISOString();
        const prev = upcomingClosureStartByStore.get(sid);
        if (!prev || new Date(iso).getTime() < new Date(prev).getTime()) {
          upcomingClosureStartByStore.set(sid, iso);
        }
      }
      if (Number.isNaN(startsAt.getTime()) || startsAt.getTime() > now.getTime()) continue;
      if (Number.isNaN(endsAt.getTime())) continue;
      activeClosureEndByStore.set(sid, endsAt.toISOString());
    }

    for (const store of storeRows as unknown as StoreRow[]) {
      const storeId = Number(store.store_id); // bigint arrives as string; see storeIds note above
      if (!Number.isInteger(storeId) || storeId < 1) continue;
      store.store_id = storeId; // normalize so downstream reads (writes, logs) use the number

      try {
        await ensureAvailabilityRow(sql, storeId);
      } catch (e) {
        log.error({ storeId, err: e }, "store_schedule_tick_ensure_availability_failed");
        continue;
      }

      // Guard per store: a throw here (e.g. malformed row data) must NOT abort the
      // whole tick and silently freeze auto open/close for every OTHER store.
      try {
        await evaluateAndPersistStoreScheduleState(
          sql,
          store,
          {
            now,
            hoursRow: hoursByStore.get(storeId),
            rushActive: rushActiveStoreIds.has(storeId),
            activeClosureEndAtIso: activeClosureEndByStore.get(storeId) ?? null,
            upcomingClosureStartAtIso: upcomingClosureStartByStore.get(storeId) ?? null,
          },
          log
        );
      } catch (e) {
        log.error({ storeId, err: e }, "store_schedule_tick_evaluate_failed");
      }

      // Single source-of-truth write for clients that don't want to
      // recompute the schedule. See migration 0381 + @gatimitra/store-status
      // for the contract these columns implement.
      try {
        await syncLiveScheduleColumnsForStore(
          sql,
          storeId,
          hoursByStore.get(storeId) ?? null,
          now,
          activeClosureEndByStore.get(storeId) ?? null,
        );
      } catch (e) {
        log.error({ storeId, err: e }, "store_schedule_tick_live_columns_write_failed");
      }
  }
  } catch (err) {
    log.error({ err }, "store_schedule_tick_query_failed");
  }
}

/** Evaluate and update status for a single store (e.g. after operating hours change). */
export async function runStoreScheduleTickForStore(
  storeId: number,
  log: { info: (o: object, msg?: string) => void; error: (o: object, msg?: string) => void }
): Promise<void> {
  if (!Number.isInteger(storeId) || storeId < 1) return;
  try {
    await withSqlRetry(async () => {
      const sql = getSql();
      await ensureAvailabilityRow(sql, storeId);
    });
  } catch (e) {
    log.error({ storeId, err: e }, "store_schedule_tick_for_store_ensure_failed");
    return;
  }
  try {
    await withSqlRetry(async () => {
    const sql = getSql();
    const now = new Date();
    const storeRows = await sql`
      SELECT
        ms.id AS store_id,
        ms.operational_status,
        ms.approval_status,
        ms.delisted_at,
        ms.is_accepting_orders,
        ms.is_active,
        ms.is_available AS ms_is_available,
        msa.auto_open_from_schedule,
        msa.block_auto_open,
        msa.manual_close_until,
        msa.unavailable_reason,
        msa.restriction_type,
        msa.is_available,
        msa.is_accepting_orders AS avail_accepting,
        msa.is_manual_override,
        msa.schedule_end_prompt_expires_at
      FROM merchant_stores ms
      LEFT JOIN merchant_store_availability msa ON msa.store_id = ms.id
      WHERE ms.id = ${storeId} AND ms.deleted_at IS NULL
    `;
    if (storeRows.length === 0) return;
    const store = storeRows[0] as StoreRow;
    const hoursRows = await sql`SELECT * FROM merchant_store_operating_hours WHERE store_id = ${storeId} LIMIT 1`;
    const hoursRow = hoursRows[0] as Record<string, unknown> | undefined;

    const rushRows = await sql`
      SELECT 1
      FROM merchant_store_rush_windows
      WHERE store_id = ${storeId}
        AND is_active = TRUE
        AND ends_at > NOW()
      LIMIT 1
    `;

    const closureRows = await sql`
      SELECT starts_at, ends_at
      FROM merchant_store_scheduled_closures
      WHERE store_id = ${storeId}
        AND status IN ('scheduled', 'active')
        AND ends_at > NOW()
      ORDER BY starts_at ASC
      LIMIT 2
    `;
    let activeClosureEndAtIso: string | null = null;
    let upcomingClosureStartAtIso: string | null = null;
    for (const row of closureRows as unknown as Array<{ starts_at: Date | string; ends_at: Date | string }>) {
      const startsAt = new Date(row.starts_at instanceof Date ? row.starts_at.toISOString() : String(row.starts_at));
      const endsAt = new Date(row.ends_at instanceof Date ? row.ends_at.toISOString() : String(row.ends_at));
      if (Number.isNaN(startsAt.getTime()) || Number.isNaN(endsAt.getTime())) continue;
      if (startsAt.getTime() <= now.getTime()) {
        activeClosureEndAtIso = endsAt.toISOString();
      } else if (!upcomingClosureStartAtIso) {
        upcomingClosureStartAtIso = startsAt.toISOString();
      }
    }

    await evaluateAndPersistStoreScheduleState(
      sql,
      store,
      {
        now,
        hoursRow,
        rushActive: rushRows.length > 0,
        activeClosureEndAtIso,
        upcomingClosureStartAtIso,
      },
      log
    );

    try {
      await syncLiveScheduleColumnsForStore(
        sql,
        storeId,
        hoursRow ?? null,
        now,
        activeClosureEndAtIso,
      );
    } catch (e) {
      log.error({ storeId, err: e }, "store_schedule_tick_for_store_live_columns_write_failed");
    }
    });
  } catch (err) {
    log.error({ storeId, err }, "store_schedule_tick_for_store_failed");
  }
}

/**
 * Single source-of-truth post-write for the 5 columns added in migration
 * 0381 (`live_schedule_phase`, `next_open_at`, `next_close_at`,
 * `manual_override_active`, `live_status_updated_at`).
 *
 * Reads the JUST-UPDATED merchant_stores row (so we see the boolean flags
 * the main tick already wrote) and the operating-hours row passed in,
 * derives the phase, and writes the five columns in one UPDATE.
 *
 * The contract these columns implement is defined in
 * `@gatimitra/store-status` — partnersite, merchant app, customer app
 * all read these columns and pass them to `formatStoreStatusLabel` so
 * the user-visible label is identical in every UI.
 */
async function syncLiveScheduleColumnsForStore(
  sql: ReturnType<typeof getSql>,
  storeId: number,
  hoursRow: Record<string, unknown> | null,
  now: Date,
  activeClosureEndAtIso: string | null,
): Promise<void> {
  // Re-read the row so we observe the flags the main tick just wrote.
  // The cost is one extra SELECT per store per 30s — negligible.
  // NOTE: merchant_stores has no `timezone` column. The engine assumes
  // STORE_TIMEZONE_DEFAULT (Asia/Kolkata) like every other helper here.
  const rows = (await sql`
    SELECT
      id,
      operational_status,
      is_accepting_orders,
      is_available,
      is_active
    FROM merchant_stores
    WHERE id = ${storeId}
    LIMIT 1
  `) as Array<{
    operational_status?: string | null;
    is_accepting_orders?: boolean | null;
    is_available?: boolean | null;
    is_active?: boolean | null;
  }>;
  const row = rows[0];
  if (!row) return;

  const tz = STORE_TIMEZONE_DEFAULT;
  const { dayOfWeek, minutesSinceMidnight } = nowInStoreTz(tz);

  // Phase derivation. Keep this in lock-step with the union in
  // @gatimitra/store-status. We don't currently distinguish BREAK / PRE_BREAK
  // here because the backend tick doesn't compute the in-between-slots
  // case yet; that's a follow-up. The partnersite/customer client will see
  // OUTSIDE_HOURS for now, which is acceptable.
  let phase: "OFF_DAY" | "WITHIN_SLOT" | "OUTSIDE_HOURS" | "NO_HOURS" = "NO_HOURS";
  if (activeClosureEndAtIso) {
    // Vacation/temp closure — treat as OFF_DAY (closed). The closure end
    // is the next-open time; we already write it into manual_close_until.
    phase = "OFF_DAY";
  } else if (!hoursRow) {
    phase = "NO_HOURS";
  } else {
    const dayKey = DAY_NAMES[dayOfWeek];
    const closedDays = normalizeClosedDays(hoursRow.closed_days);
    const isDayClosed =
      closedDays.some((d) => String(d).trim().toLowerCase() === dayKey) ||
      hoursRow[`${dayKey}_open`] !== true;
    if (isDayClosed) {
      phase = "OFF_DAY";
    } else if (isWithinOperatingHours(hoursRow, dayOfWeek, minutesSinceMidnight)) {
      phase = "WITHIN_SLOT";
    } else {
      phase = "OUTSIDE_HOURS";
    }
  }

  // Next-open ISO: the same helper the rest of the engine uses.
  let nextOpenAtIso: string | null = null;
  try {
    if (hoursRow) {
      nextOpenAtIso = getNextOpenIso(hoursRow, dayOfWeek, minutesSinceMidnight, now);
    } else if (activeClosureEndAtIso) {
      nextOpenAtIso = activeClosureEndAtIso;
    }
  } catch {
    // never throw from the tick — leave null
  }

  // Next-close ISO: when WITHIN_SLOT, find the slot end. For other
  // phases the store is currently closed, so next_close is null.
  let nextCloseAtIso: string | null = null;
  if (phase === "WITHIN_SLOT" && hoursRow) {
    try {
      const next = getNextOpenClose(hoursRow, dayOfWeek, minutesSinceMidnight);
      if (next.next_close_time) {
        // Build today's ISO timestamp for HH:mm in IST. Mirrors the
        // logic in resolveNextSlotTransitionIso just above.
        const ist = new Intl.DateTimeFormat("en-CA", {
          timeZone: tz,
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
        }).formatToParts(now);
        const y = ist.find((p) => p.type === "year")?.value ?? "1970";
        const m = ist.find((p) => p.type === "month")?.value ?? "01";
        const d = ist.find((p) => p.type === "day")?.value ?? "01";
        nextCloseAtIso = toIsoOrNull(`${y}-${m}-${d}T${next.next_close_time}:00+05:30`);
      }
    } catch {
      // leave null
    }
  }

  // Align merchant_stores + availability when schedule phase is closed but flags drifted.
  await reconcileOfflineWhenScheduleClosed(sql, storeId, phase, activeClosureEndAtIso, row);

  // Manual override: schedule says open, but the live flags say closed.
  // `is_accepting_orders === true` is the canonical "live open" signal
  // in merchant_stores. operational_status is a denormalisation we also
  // check for robustness.
  const liveOpen =
    row.is_accepting_orders === true &&
    row.is_active !== false &&
    row.is_available !== false &&
    String(row.operational_status || "").toUpperCase() === "OPEN";
  const manualOverrideActive = phase === "WITHIN_SLOT" && !liveOpen;

  // When the store is open, next_open is null; the client uses next_close
  // to drive a "closes in X" countdown. When closed, next_close is null.
  if (phase === "WITHIN_SLOT" && liveOpen) {
    nextOpenAtIso = null;
  }
  if (phase !== "WITHIN_SLOT") {
    nextCloseAtIso = null;
  }

  // Conditional (default): write only when one of the four values changes, or to backfill a
  // row never written (live_status_updated_at IS NULL, which the due query also selects). Every
  // merchant_stores UPDATE also moves updated_at (trigger) and with it the menu version/ETag.
  await sql`
    UPDATE merchant_stores
    SET
      live_schedule_phase    = ${phase},
      next_open_at           = ${nextOpenAtIso},
      next_close_at          = ${nextCloseAtIso},
      manual_override_active = ${manualOverrideActive},
      live_status_updated_at = NOW()
    WHERE id = ${storeId}
      AND (
        NOT ${storeScheduleConditionalWritesEnabled()}::boolean
        OR live_status_updated_at IS NULL
        OR live_schedule_phase IS DISTINCT FROM ${phase}::text
        OR next_open_at IS DISTINCT FROM ${nextOpenAtIso}::timestamptz
        OR next_close_at IS DISTINCT FROM ${nextCloseAtIso}::timestamptz
        OR manual_override_active IS DISTINCT FROM ${manualOverrideActive}::boolean
      )
  `;
}
