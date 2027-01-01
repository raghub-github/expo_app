/**
 * KOT print engine — server side (migration 0678).
 *
 * The database creates one AUTO_ACCEPT job per accepted order (trigger) and enforces the job state
 * machine, the immutable snapshot and claim fencing (guard trigger). This service:
 *   - routes jobs to the chosen printer — the ticket's own or the store's default, else the most
 *     recently connected one — and its host device (remote-print approval),
 *   - builds each job's ticket snapshot once,
 *   - lets the host device claim a job (atomic, lease, claim generation = fencing token) and report
 *     progress; every report is fenced on (device, claim generation),
 *   - runs the sweep: lease expiry, cancellation for cancelled/finished orders, a reconciler for
 *     any acceptance the trigger missed,
 *   - handles people's actions: approve remote print, reroute, retry (with duplicate warning),
 *     reprint (always a new MANUAL_REPRINT job), cancel, confirm printed.
 *
 * Nothing here talks to a printer. Physical printing happens only on the host device.
 */
import type { Sql, TransactionSql } from "postgres";
import { kotPrintStoreIds } from "./kot-print.flags.js";
import { loadKotSnapshot } from "./kot-print.snapshot.js";

export type KotRole = "OWNER" | "MANAGER" | "STAFF";
export type KotActor = {
  userSub: string;
  role: KotRole;
  staffId: number | null;
  storeId: number;
  /** x-gm-device-id of the calling device, when it sent one. */
  deviceId: string | null;
};

export type TicketKind = "MANAGER" | "KITCHEN";
export const PRE_DISPATCH = ["CREATED", "WAITING_FOR_PRINTER", "WAITING_FOR_DEVICE", "WAITING_FOR_APPROVAL"] as const;
export const NEEDS_ATTENTION = ["PARTIALLY_PRINTED", "FAILED", "OUTCOME_UNKNOWN"] as const;
/** orders_food.order_status values that cancel an automatic job not yet sent to a printer (D8). */
export const ORDER_ENDED_STATUSES = ["CANCELLED", "DELIVERED", "RTO", "READY_FOR_PICKUP", "OUT_FOR_DELIVERY"] as const;

export const LEASE_CLAIM_SECONDS = 30;
export const LEASE_DISPATCH_SECONDS = 90;
/** A host device that has not sent a heartbeat for this long is treated as away. */
export const DEVICE_FRESH_SECONDS = 90;
/** Accepted orders this recent without an automatic job are repaired by the sweep. */
export const RECONCILE_WINDOW_MINUTES = 30;
/** The acceptance trigger (0678) records jobs only while the sweep ran within this many minutes. */
export const ENGINE_ALIVE_MINUTES = 10;
/**
 * An automatic KOT is printed without a person only within this many minutes of its job being
 * created (or of a person last releasing it). Older ones wait for "Print now", so a printer or
 * device that comes back late never prints a pile of old KOTs.
 */
export const AUTO_PRINT_WINDOW_MINUTES = 30;
/** SQL fragment: this automatic job is outside its print window. `alias` is "" or e.g. "j.". Constants only, no input. */
const AUTO_WINDOW_PASSED_SQL = (alias: string) =>
  `(${alias}job_kind = 'AUTO_ACCEPT' AND GREATEST(${alias}created_at, COALESCE(${alias}remote_approved_at, ${alias}created_at))
     < now() - make_interval(mins => ${AUTO_PRINT_WINDOW_MINUTES}))`;

export class KotError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message?: string,
  ) {
    super(message ?? code);
    this.name = "KotError";
  }
}

type Tx = TransactionSql | Sql;

const isManager = (a: KotActor) => a.role === "OWNER" || a.role === "MANAGER";
function requireManager(a: KotActor) {
  if (!isManager(a)) throw new KotError(403, "owner_or_manager_required");
}

/** Who did it, for the job event log (transaction-local). */
async function setActor(tx: Tx, a: { type: "USER" | "DEVICE" | "SYSTEM"; id?: string | null; devicePk?: number | null; reason?: string | null }) {
  await tx`SELECT set_config('gm.kot_actor_type', ${a.type}, true),
                  set_config('gm.kot_actor_id', ${a.id ?? ""}, true),
                  set_config('gm.kot_device_pk', ${a.devicePk != null ? String(a.devicePk) : ""}, true),
                  set_config('gm.kot_reason', ${a.reason ?? ""}, true)`;
}

const userActorId = (a: KotActor) => (a.staffId ? `${a.userSub}#staff:${a.staffId}` : a.userSub);

// ─── Settings ───────────────────────────────────────────────────────────────

export type PrintSettings = {
  autoPrintEnabled: boolean;
  managerTicketEnabled: boolean;
  kitchenTicketEnabled: boolean;
  defaultPrinterId: number | null;
  failoverPolicy: "MANUAL";
  staffCanReprint: boolean;
  /** Printer for one ticket only; null = the default printer. */
  managerPrinterId: number | null;
  kitchenPrinterId: number | null;
  managerCopies: number;
  kitchenCopies: number;
  /** False until migration 0683 is applied: the four settings above cannot be changed yet. */
  ticketPrintersSupported: boolean;
  updatedAt: string | null;
};

const TICKET_PRINTER_KEYS = ["managerPrinterId", "kitchenPrinterId", "managerCopies", "kitchenCopies"] as const;

export async function getSettings(sql: Tx, storeId: number): Promise<PrintSettings> {
  // The row is read as JSON so the 0683 columns are simply absent before that migration.
  const [r] = await sql`
    SELECT to_jsonb(s) AS settings,
           EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = 'store_print_settings'::regclass
                     AND a.attname = 'kitchen_printer_id' AND NOT a.attisdropped) AS ticket_printers
    FROM (SELECT 1) one LEFT JOIN store_print_settings s ON s.store_id = ${storeId}`;
  const row = capabilityObject(r?.settings);
  const pk = (v: unknown) => (v != null ? Number(v) : null);
  const flag = (v: unknown, missing: boolean) => (v == null ? missing : v === true);
  return {
    autoPrintEnabled: flag(row.auto_print_enabled, true),
    managerTicketEnabled: flag(row.manager_ticket_enabled, true),
    kitchenTicketEnabled: flag(row.kitchen_ticket_enabled, true),
    defaultPrinterId: pk(row.default_printer_id),
    failoverPolicy: "MANUAL",
    staffCanReprint: flag(row.staff_can_reprint, false),
    managerPrinterId: pk(row.manager_printer_id),
    kitchenPrinterId: pk(row.kitchen_printer_id),
    managerCopies: Number(row.manager_copies ?? 1),
    kitchenCopies: Number(row.kitchen_copies ?? 1),
    ticketPrintersSupported: !!r?.ticket_printers,
    updatedAt: row.updated_at ? new Date(row.updated_at as string).toISOString() : null,
  };
}

/** The printer the store chose for a job's tickets (null = none chosen). */
export function configuredPrinterFor(
  tickets: readonly string[],
  s: Pick<PrintSettings, "defaultPrinterId" | "managerPrinterId" | "kitchenPrinterId">,
): number | null {
  if (tickets.length === 1) return (tickets[0] === "MANAGER" ? s.managerPrinterId : s.kitchenPrinterId) ?? s.defaultPrinterId;
  return s.defaultPrinterId ?? s.managerPrinterId ?? s.kitchenPrinterId;
}

export async function updateSettings(
  sql: Sql,
  actor: KotActor,
  patch: Partial<
    Pick<
      PrintSettings,
      "autoPrintEnabled" | "managerTicketEnabled" | "kitchenTicketEnabled" | "defaultPrinterId" | "staffCanReprint" | (typeof TICKET_PRINTER_KEYS)[number]
    >
  >,
): Promise<PrintSettings> {
  requireManager(actor);
  return sql.begin(async (tx) => {
    const cur = await getSettings(tx, actor.storeId);
    const next = { ...cur, ...patch };
    if (!next.managerTicketEnabled && !next.kitchenTicketEnabled) throw new KotError(400, "at_least_one_ticket_required");
    const changesTicketPrinters = TICKET_PRINTER_KEYS.some((k) => patch[k] !== undefined);
    if (changesTicketPrinters && !cur.ticketPrintersSupported) throw new KotError(409, "ticket_printers_not_available");
    // The default is always checked; a ticket printer only when it is being changed.
    const check = new Set([next.defaultPrinterId, patch.managerPrinterId, patch.kitchenPrinterId].filter((v): v is number => v != null));
    for (const printerId of check) {
      const [p] = await tx`SELECT p.id FROM store_printers p JOIN store_print_devices d ON d.id = p.host_device_pk
                           WHERE p.id = ${printerId} AND p.store_id = ${actor.storeId}
                             AND p.removed_at IS NULL AND d.revoked_at IS NULL`;
      if (!p) throw new KotError(400, "printer_not_available");
    }
    await tx`INSERT INTO store_print_settings (store_id, auto_print_enabled, manager_ticket_enabled, kitchen_ticket_enabled,
                                               default_printer_id, staff_can_reprint, updated_by, updated_at)
             VALUES (${actor.storeId}, ${next.autoPrintEnabled}, ${next.managerTicketEnabled}, ${next.kitchenTicketEnabled},
                     ${next.defaultPrinterId}, ${next.staffCanReprint}, ${userActorId(actor)}, now())
             ON CONFLICT (store_id) DO UPDATE SET
               auto_print_enabled = EXCLUDED.auto_print_enabled,
               manager_ticket_enabled = EXCLUDED.manager_ticket_enabled,
               kitchen_ticket_enabled = EXCLUDED.kitchen_ticket_enabled,
               default_printer_id = EXCLUDED.default_printer_id,
               staff_can_reprint = EXCLUDED.staff_can_reprint,
               updated_by = EXCLUDED.updated_by,
               updated_at = now()`;
    if (changesTicketPrinters) {
      await tx`UPDATE store_print_settings SET manager_printer_id = ${next.managerPrinterId}, kitchen_printer_id = ${next.kitchenPrinterId},
                      manager_copies = ${next.managerCopies}, kitchen_copies = ${next.kitchenCopies}
               WHERE store_id = ${actor.storeId}`;
    }
    return getSettings(tx, actor.storeId);
  });
}

// ─── Devices ────────────────────────────────────────────────────────────────

export type DeviceInput = {
  platform: "android" | "ios" | "web" | "agent" | "simulator";
  appVersion?: string | null;
  deviceName?: string | null;
  capabilities?: Record<string, unknown> | null;
  pushToken?: string | null;
};

const DEVICE_ID_RE = /^[A-Za-z0-9_.:-]{8,128}$/;

export async function registerDevice(sql: Sql, actor: KotActor, input: DeviceInput) {
  if (!actor.deviceId || !DEVICE_ID_RE.test(actor.deviceId)) throw new KotError(400, "device_id_required");
  const [existing] = await sql`SELECT id, revoked_at FROM store_print_devices
                               WHERE store_id = ${actor.storeId} AND device_id = ${actor.deviceId}`;
  if (existing?.revoked_at && !isManager(actor)) throw new KotError(403, "device_revoked");
  const [row] = await sql`
    INSERT INTO store_print_devices (store_id, device_id, platform, app_version, device_name, capabilities, push_token,
                                     registered_by_user, registered_by_staff, last_heartbeat_at)
    VALUES (${actor.storeId}, ${actor.deviceId}, ${input.platform}, ${input.appVersion ?? null},
            ${(input.deviceName ?? "").slice(0, 80) || null}, ${JSON.stringify(input.capabilities ?? {})}::text::jsonb,
            ${input.pushToken ?? null}, ${actor.userSub}, ${actor.staffId}, now())
    ON CONFLICT (store_id, device_id) DO UPDATE SET
      platform = EXCLUDED.platform,
      app_version = EXCLUDED.app_version,
      device_name = COALESCE(EXCLUDED.device_name, store_print_devices.device_name),
      capabilities = EXCLUDED.capabilities,
      push_token = COALESCE(EXCLUDED.push_token, store_print_devices.push_token),
      last_heartbeat_at = now(),
      revoked_at = NULL,
      revoked_by = NULL,
      updated_at = now()
    RETURNING id`;
  return { devicePk: Number(row!.id) };
}

async function ownDevice(sql: Tx, actor: KotActor): Promise<number> {
  if (!actor.deviceId) throw new KotError(400, "device_id_required");
  const [d] = await sql`SELECT id, revoked_at FROM store_print_devices
                        WHERE store_id = ${actor.storeId} AND device_id = ${actor.deviceId}`;
  if (!d) throw new KotError(409, "device_not_registered");
  if (d.revoked_at) throw new KotError(403, "device_revoked");
  return Number(d.id);
}

export type PrinterStatusReport = { printerId: number; status: "CONNECTED" | "DISCONNECTED" | "ERROR" | "UNKNOWN"; detail?: string | null };

/** Heartbeat from a device: keeps it routable and updates its printers' status. */
export async function heartbeat(sql: Sql, actor: KotActor, printers: PrinterStatusReport[] = []) {
  const devicePk = await ownDevice(sql, actor);
  await sql`UPDATE store_print_devices SET last_heartbeat_at = now(), updated_at = now() WHERE id = ${devicePk}`;
  for (const p of printers.slice(0, 20)) {
    await sql`UPDATE store_printers SET status = ${p.status}, status_detail = ${(p.detail ?? "").slice(0, 200) || null},
                     last_connected_at = CASE WHEN ${p.status} = 'CONNECTED' AND (status <> 'CONNECTED' OR last_connected_at IS NULL)
                                              THEN now() ELSE last_connected_at END,
                     updated_at = now()
              WHERE id = ${p.printerId} AND host_device_pk = ${devicePk} AND removed_at IS NULL`;
  }
  // A printer that is back: its queued jobs become claimable again.
  await sql.begin(async (tx) => {
    await setActor(tx, { type: "DEVICE", id: actor.deviceId, devicePk, reason: "PRINTER_AVAILABLE" });
    await tx`UPDATE kot_print_jobs j SET status = 'CREATED', status_reason = NULL
             FROM store_printers p
             WHERE j.target_printer_id = p.id AND p.host_device_pk = ${devicePk} AND p.status = 'CONNECTED'
               AND j.store_id = ${actor.storeId} AND j.status IN ('WAITING_FOR_PRINTER', 'WAITING_FOR_DEVICE')`;
  });
  return { devicePk };
}

export async function revokeDevice(sql: Sql, actor: KotActor, devicePk: number) {
  requireManager(actor);
  return sql.begin(async (tx) => {
    await setActor(tx, { type: "USER", id: userActorId(actor), reason: "DEVICE_REVOKED" });
    const [d] = await tx`UPDATE store_print_devices SET revoked_at = now(), revoked_by = ${userActorId(actor)}, updated_at = now()
                         WHERE id = ${devicePk} AND store_id = ${actor.storeId} AND revoked_at IS NULL RETURNING id`;
    if (!d) throw new KotError(404, "device_not_found");
    await tx`UPDATE store_print_remote_grants SET revoked_at = now(), revoked_by = ${userActorId(actor)}
             WHERE device_pk = ${devicePk} AND revoked_at IS NULL`;
    // Unclaimed jobs routed to it wait for a printer again (a person picks another).
    await tx`UPDATE kot_print_jobs SET status = 'WAITING_FOR_PRINTER', status_reason = 'DEVICE_REVOKED', target_device_pk = NULL, target_printer_id = NULL
             WHERE store_id = ${actor.storeId} AND target_device_pk = ${devicePk}
               AND status IN ('CREATED', 'WAITING_FOR_DEVICE', 'WAITING_FOR_APPROVAL')`;
    return { ok: true };
  });
}

export async function listDevices(sql: Sql, storeId: number) {
  const rows = await sql`
    SELECT d.id, d.platform, d.device_name, d.app_version, d.last_heartbeat_at, d.revoked_at, d.first_seen_at,
           (d.last_heartbeat_at > now() - make_interval(secs => ${DEVICE_FRESH_SECONDS})) AS online,
           EXISTS (SELECT 1 FROM store_print_remote_grants g WHERE g.device_pk = d.id AND g.revoked_at IS NULL) AS remote_print_allowed
    FROM store_print_devices d WHERE d.store_id = ${storeId} ORDER BY d.revoked_at NULLS FIRST, d.last_heartbeat_at DESC NULLS LAST`;
  return rows.map((r) => ({
    id: Number(r.id),
    platform: r.platform as string,
    deviceName: (r.device_name as string | null) ?? null,
    appVersion: (r.app_version as string | null) ?? null,
    online: !!r.online,
    revoked: !!r.revoked_at,
    remotePrintAllowed: !!r.remote_print_allowed,
    lastSeenAt: r.last_heartbeat_at ? new Date(r.last_heartbeat_at as string).toISOString() : null,
  }));
}

// ─── Printers ───────────────────────────────────────────────────────────────

export type PrinterInput = {
  localKey: string;
  displayName: string;
  connectionType: "BLUETOOTH_CLASSIC" | "BLE" | "USB" | "NETWORK" | "SYSTEM_DIALOG" | "BROWSER" | "LOCAL_AGENT" | "SIMULATED";
  protocol?: "ESC_POS" | "SYSTEM_PRINT" | "UNKNOWN";
  paperWidthMm: 58 | 80;
  manufacturer?: string | null;
  model?: string | null;
  capabilities?: Record<string, unknown> | null;
  status?: "CONNECTED" | "DISCONNECTED" | "ERROR" | "UNKNOWN";
};

/** A device registers a printer it can reach (owner/manager). The printer is hosted by that device. */
export async function upsertPrinter(sql: Sql, actor: KotActor, input: PrinterInput) {
  requireManager(actor);
  const devicePk = await ownDevice(sql, actor);
  const [row] = await sql`
    INSERT INTO store_printers (store_id, host_device_pk, local_key, display_name, manufacturer, model, connection_type,
                                protocol, paper_width_mm, capabilities, status, last_connected_at)
    VALUES (${actor.storeId}, ${devicePk}, ${input.localKey}, ${input.displayName.slice(0, 80)},
            ${input.manufacturer?.slice(0, 80) ?? null}, ${input.model?.slice(0, 80) ?? null}, ${input.connectionType},
            ${input.protocol ?? "ESC_POS"}, ${input.paperWidthMm}, ${JSON.stringify(input.capabilities ?? {})}::text::jsonb,
            ${input.status ?? "UNKNOWN"}, CASE WHEN ${input.status ?? "UNKNOWN"} = 'CONNECTED' THEN now() END)
    ON CONFLICT (host_device_pk, local_key) WHERE removed_at IS NULL DO UPDATE SET
      display_name = EXCLUDED.display_name, manufacturer = EXCLUDED.manufacturer, model = EXCLUDED.model,
      connection_type = EXCLUDED.connection_type, protocol = EXCLUDED.protocol, paper_width_mm = EXCLUDED.paper_width_mm,
      capabilities = EXCLUDED.capabilities, status = EXCLUDED.status, updated_at = now(),
      last_connected_at = CASE WHEN EXCLUDED.status = 'CONNECTED' AND (store_printers.status <> 'CONNECTED' OR store_printers.last_connected_at IS NULL)
                               THEN now() ELSE store_printers.last_connected_at END
    RETURNING id`;
  return { printerId: Number(row!.id) };
}

/** How a printer's tickets are laid out and sent (validated by the route; the device normalises it again). */
export type PrinterProfileInput = { paperWidthMm: 58 | 80 } & Record<string, unknown>;

/**
 * Rename a printer, change its paper width or its print profile (columns, cutter, feed, darkness,
 * text encoding) from any of the store's devices (owner/manager). The host device reads the profile
 * from here on its next job. Connection details stay on the host device.
 */
export async function updatePrinter(sql: Sql, actor: KotActor, printerId: number, input: { displayName?: string; paperWidthMm?: 58 | 80; profile?: PrinterProfileInput }) {
  requireManager(actor);
  const displayName = input.displayName === undefined ? null : input.displayName.trim().slice(0, 80);
  if (displayName === "") throw new KotError(400, "invalid_request");
  const width = input.paperWidthMm ?? null;
  const profile = input.profile ?? null;
  if (displayName === null && width === null && profile === null) throw new KotError(400, "invalid_request");
  if (profile && width !== null && profile.paperWidthMm !== width) throw new KotError(400, "invalid_request");
  return sql.begin(async (tx) => {
    await setActor(tx, { type: "USER", id: userActorId(actor), reason: "PRINTER_UPDATED" });
    const [p] = await tx`
      UPDATE store_printers
         SET display_name = COALESCE(${displayName}::text, display_name),
             paper_width_mm = COALESCE(${width ?? profile?.paperWidthMm ?? null}::int, paper_width_mm),
             capabilities = CASE WHEN ${profile !== null}::boolean
                                 THEN (CASE WHEN jsonb_typeof(capabilities) = 'object' THEN capabilities ELSE '{}'::jsonb END)
                                      || jsonb_build_object('profile', ${JSON.stringify(profile)}::text::jsonb)
                                 ELSE capabilities END,
             updated_at = now()
       WHERE id = ${printerId} AND store_id = ${actor.storeId} AND removed_at IS NULL
       RETURNING id`;
    if (!p) throw new KotError(404, "printer_not_found");
    return { ok: true as const };
  });
}

export async function removePrinter(sql: Sql, actor: KotActor, printerId: number) {
  requireManager(actor);
  return sql.begin(async (tx) => {
    await setActor(tx, { type: "USER", id: userActorId(actor), reason: "PRINTER_REMOVED" });
    const [p] = await tx`UPDATE store_printers SET removed_at = now(), updated_at = now()
                         WHERE id = ${printerId} AND store_id = ${actor.storeId} AND removed_at IS NULL RETURNING id`;
    if (!p) throw new KotError(404, "printer_not_found");
    await tx`UPDATE store_print_settings SET default_printer_id = NULL, updated_at = now(), updated_by = ${userActorId(actor)}
             WHERE store_id = ${actor.storeId} AND default_printer_id = ${printerId}`;
    if ((await getSettings(tx, actor.storeId)).ticketPrintersSupported) {
      await tx`UPDATE store_print_settings SET manager_printer_id = NULLIF(manager_printer_id, ${printerId}::bigint),
                      kitchen_printer_id = NULLIF(kitchen_printer_id, ${printerId}::bigint), updated_at = now(), updated_by = ${userActorId(actor)}
               WHERE store_id = ${actor.storeId} AND ${printerId}::bigint IN (manager_printer_id, kitchen_printer_id)`;
    }
    await tx`UPDATE kot_print_jobs SET status = 'WAITING_FOR_PRINTER', status_reason = 'PRINTER_REMOVED', target_printer_id = NULL, target_device_pk = NULL
             WHERE store_id = ${actor.storeId} AND target_printer_id = ${printerId}
               AND status IN ('CREATED', 'WAITING_FOR_DEVICE', 'WAITING_FOR_APPROVAL', 'WAITING_FOR_PRINTER')`;
    return { ok: true };
  });
}

/** jsonb → plain object (a row written before this field existed, or a non-object value, gives {}). */
function capabilityObject(v: unknown): Record<string, unknown> {
  let x = v;
  if (typeof x === "string") {
    try {
      x = JSON.parse(x);
    } catch {
      return {};
    }
  }
  return x && typeof x === "object" && !Array.isArray(x) ? (x as Record<string, unknown>) : {};
}

export async function listPrinters(sql: Sql, storeId: number) {
  const rows = await sql`
    SELECT p.id, p.display_name, p.manufacturer, p.model, p.connection_type, p.protocol, p.paper_width_mm, p.status,
           p.status_detail, p.capabilities, p.last_connected_at, p.last_success_at, p.host_device_pk, d.device_name, d.platform,
           (d.last_heartbeat_at > now() - make_interval(secs => ${DEVICE_FRESH_SECONDS})) AS host_online,
           (s.default_printer_id = p.id) AS is_default
    FROM store_printers p
    JOIN store_print_devices d ON d.id = p.host_device_pk
    LEFT JOIN store_print_settings s ON s.store_id = p.store_id
    WHERE p.store_id = ${storeId} AND p.removed_at IS NULL AND d.revoked_at IS NULL
    ORDER BY (s.default_printer_id = p.id) DESC NULLS LAST, p.id`;
  return rows.map((r) => ({
    id: Number(r.id),
    displayName: r.display_name as string,
    manufacturer: (r.manufacturer as string | null) ?? null,
    model: (r.model as string | null) ?? null,
    connectionType: r.connection_type as string,
    protocol: r.protocol as string,
    paperWidthMm: Number(r.paper_width_mm),
    // "Connected" is only as fresh as the device that says so: with its phone or computer away the
    // state is not known.
    status: !r.host_online && r.status === "CONNECTED" ? "UNKNOWN" : (r.status as string),
    statusDetail: !r.host_online && r.status === "CONNECTED" ? "The phone or computer of this printer is offline" : ((r.status_detail as string | null) ?? null),
    hostDeviceId: Number(r.host_device_pk),
    hostDeviceName: (r.device_name as string | null) ?? null,
    hostPlatform: r.platform as string,
    hostOnline: !!r.host_online,
    isDefault: !!r.is_default,
    lastConnectedAt: r.last_connected_at ? new Date(r.last_connected_at as string).toISOString() : null,
    lastSuccessAt: r.last_success_at ? new Date(r.last_success_at as string).toISOString() : null,
    /** What the host device reported (profile and support flags; never addresses). */
    capabilities: capabilityObject(r.capabilities),
  }));
}

// ─── Remote-print grants ────────────────────────────────────────────────────

export async function grantRemotePrint(sql: Sql, actor: KotActor, devicePk: number) {
  requireManager(actor);
  const [d] = await sql`SELECT id FROM store_print_devices WHERE id = ${devicePk} AND store_id = ${actor.storeId} AND revoked_at IS NULL`;
  if (!d) throw new KotError(404, "device_not_found");
  await sql`INSERT INTO store_print_remote_grants (store_id, device_pk, granted_by_user, granted_by_role, granted_by_staff)
            VALUES (${actor.storeId}, ${devicePk}, ${actor.userSub}, ${actor.role}, ${actor.staffId})
            ON CONFLICT (store_id, device_pk) WHERE revoked_at IS NULL DO NOTHING`;
  return { ok: true };
}

export async function revokeRemotePrint(sql: Sql, actor: KotActor, devicePk: number) {
  requireManager(actor);
  const rows = await sql`UPDATE store_print_remote_grants SET revoked_at = now(), revoked_by = ${userActorId(actor)}
                         WHERE store_id = ${actor.storeId} AND device_pk = ${devicePk} AND revoked_at IS NULL RETURNING id`;
  return { ok: true, revoked: rows.length };
}

export async function listGrants(sql: Sql, storeId: number) {
  const rows = await sql`SELECT g.id, g.device_pk, d.device_name, g.granted_by_role, g.granted_at, g.revoked_at
                         FROM store_print_remote_grants g JOIN store_print_devices d ON d.id = g.device_pk
                         WHERE g.store_id = ${storeId} ORDER BY g.granted_at DESC LIMIT 100`;
  return rows.map((r) => ({
    id: Number(r.id),
    deviceId: Number(r.device_pk),
    deviceName: (r.device_name as string | null) ?? null,
    grantedByRole: r.granted_by_role as string,
    grantedAt: new Date(r.granted_at as string).toISOString(),
    revokedAt: r.revoked_at ? new Date(r.revoked_at as string).toISOString() : null,
  }));
}

// ─── Routing ────────────────────────────────────────────────────────────────

type JobRow = {
  id: string;
  store_id: string;
  orders_core_id: string | null;
  orders_food_id: string | null;
  job_kind: string;
  status: string;
  snapshot: unknown;
  tickets: string[];
  target_printer_id: string | null;
  target_device_pk: string | null;
  accepted_on_device_id: string | null;
  remote_approved_at: string | null;
  auto_window_passed?: boolean;
};

export type RouteDecision =
  | { status: "CREATED"; printerId: number; devicePk: number; reason: null }
  | { status: "WAITING_FOR_DEVICE"; printerId: number; devicePk: number; reason: "PRINTER_DEVICE_OFFLINE" }
  | { status: "WAITING_FOR_APPROVAL"; printerId: number; devicePk: number; reason: "REMOTE_PRINT_NOT_ALLOWED" | "AUTO_PRINT_WINDOW_PASSED" }
  | { status: "WAITING_FOR_PRINTER"; printerId: null; devicePk: null; reason: "NO_DEFAULT_PRINTER" | "NO_PRINTER_CONNECTED" | "PRINTER_UNAVAILABLE" };

/**
 * Pure routing rule. An automatic job prints without asking only on a device that accepted the
 * order itself, or that an owner/manager allowed to print remotely ("Always allow"), or after a
 * one-time approval. Manual prints were requested by a person for that printer. An automatic job
 * outside its print window (AUTO_PRINT_WINDOW_MINUTES) never prints without a person.
 */
export function decideRoute(input: {
  jobKind: string;
  printer: { id: number; devicePk: number; deviceId: string; deviceRevoked: boolean; removed: boolean; deviceFresh: boolean } | null;
  acceptedOnDeviceId: string | null;
  hasGrant: boolean;
  approvedOnce: boolean;
  autoWindowPassed?: boolean;
}): RouteDecision {
  const p = input.printer;
  if (!p) return { status: "WAITING_FOR_PRINTER", printerId: null, devicePk: null, reason: "NO_DEFAULT_PRINTER" };
  if (p.removed || p.deviceRevoked) return { status: "WAITING_FOR_PRINTER", printerId: null, devicePk: null, reason: "PRINTER_UNAVAILABLE" };
  if (input.jobKind === "AUTO_ACCEPT" && input.autoWindowPassed) {
    return { status: "WAITING_FOR_APPROVAL", printerId: p.id, devicePk: p.devicePk, reason: "AUTO_PRINT_WINDOW_PASSED" };
  }
  const allowed =
    input.jobKind !== "AUTO_ACCEPT" || input.approvedOnce || input.hasGrant || (!!input.acceptedOnDeviceId && input.acceptedOnDeviceId === p.deviceId);
  if (!allowed) return { status: "WAITING_FOR_APPROVAL", printerId: p.id, devicePk: p.devicePk, reason: "REMOTE_PRINT_NOT_ALLOWED" };
  if (!p.deviceFresh) return { status: "WAITING_FOR_DEVICE", printerId: p.id, devicePk: p.devicePk, reason: "PRINTER_DEVICE_OFFLINE" };
  return { status: "CREATED", printerId: p.id, devicePk: p.devicePk, reason: null };
}

async function loadPrinterForRoute(tx: Tx, storeId: number, printerId: number | null) {
  if (printerId == null) return null;
  const [p] = await tx`
    SELECT p.id, p.host_device_pk, d.device_id, (d.revoked_at IS NOT NULL) AS revoked, (p.removed_at IS NOT NULL) AS removed,
           (d.last_heartbeat_at > now() - make_interval(secs => ${DEVICE_FRESH_SECONDS})) AS fresh,
           EXISTS (SELECT 1 FROM store_print_remote_grants g WHERE g.device_pk = d.id AND g.store_id = ${storeId} AND g.revoked_at IS NULL) AS granted
    FROM store_printers p JOIN store_print_devices d ON d.id = p.host_device_pk
    WHERE p.id = ${printerId} AND p.store_id = ${storeId}`;
  if (!p) return null;
  return {
    printer: { id: Number(p.id), devicePk: Number(p.host_device_pk), deviceId: String(p.device_id), deviceRevoked: !!p.revoked, removed: !!p.removed, deviceFresh: !!p.fresh },
    granted: !!p.granted,
  };
}

/**
 * SQL: printer `p` on device `d` is connected right now (its device said so within DEVICE_FRESH_SECONDS).
 * Simulated printers are never chosen by themselves: they print nothing. Constants only, no input.
 */
const CONNECTED_PRINTER_SQL = `(p.removed_at IS NULL AND d.revoked_at IS NULL AND p.status = 'CONNECTED' AND p.connection_type <> 'SIMULATED'
     AND d.last_heartbeat_at > now() - make_interval(secs => ${DEVICE_FRESH_SECONDS}))`;

/**
 * With no printer chosen in the settings: the most recently connected printer that is connected now.
 * A printer that was working before and has come back counts, because coming back is a new connection.
 * Order: the job's current printer if still connected (never switch for no reason), printers allowed to
 * print this order without asking, direct printers before print dialogs, then the latest connection.
 */
async function pickConnectedPrinter(tx: Tx, storeId: number, opts: { currentPrinterId?: number | null; acceptedOnDeviceId?: string | null } = {}) {
  const [p] = await tx`
    SELECT p.id FROM store_printers p JOIN store_print_devices d ON d.id = p.host_device_pk
    WHERE p.store_id = ${storeId} AND ${tx.unsafe(CONNECTED_PRINTER_SQL)}
    ORDER BY (p.id = ${opts.currentPrinterId ?? null}::bigint) DESC NULLS LAST,
             (d.device_id = ${opts.acceptedOnDeviceId ?? null}::text
              OR EXISTS (SELECT 1 FROM store_print_remote_grants g WHERE g.device_pk = d.id AND g.store_id = p.store_id AND g.revoked_at IS NULL)) DESC NULLS LAST,
             (p.connection_type IN ('SYSTEM_DIALOG', 'BROWSER')),
             p.last_connected_at DESC NULLS LAST, p.last_success_at DESC NULLS LAST, p.id
    LIMIT 1`;
  return p ? Number(p.id) : null;
}

/**
 * Routes one job that is not yet claimable: ensures its snapshot exists, then picks printer and
 * device. Returns the new status (or null when the job moved on meanwhile).
 */
export async function routeJob(sql: Sql, jobId: number, now = new Date()): Promise<string | null> {
  const [job] = (await sql`SELECT id, store_id, orders_core_id, orders_food_id, job_kind, status, snapshot, target_printer_id,
                                  target_device_pk, accepted_on_device_id, remote_approved_at
                           FROM kot_print_jobs WHERE id = ${jobId}`) as unknown as JobRow[];
  if (!job || !(PRE_DISPATCH as readonly string[]).includes(job.status)) return null;
  const storeId = Number(job.store_id);

  // 1. Snapshot, once (outside the routing transaction: it reads the order).
  if (job.snapshot == null && job.orders_food_id != null) {
    const snap = await loadKotSnapshot(sql, storeId, Number(job.orders_food_id), now);
    if (snap) {
      await sql`UPDATE kot_print_jobs SET snapshot = ${JSON.stringify(snap)}::text::jsonb, snapshot_version = 1, snapshot_at = now()
                WHERE id = ${jobId} AND snapshot IS NULL`;
    }
  }

  return sql.begin(async (tx) => {
    await setActor(tx, { type: "SYSTEM", reason: "ROUTED" });
    const [j] = (await tx`SELECT id, store_id, orders_core_id, orders_food_id, job_kind, status, snapshot, tickets, target_printer_id,
                                 target_device_pk, accepted_on_device_id, remote_approved_at,
                                 ${tx.unsafe(AUTO_WINDOW_PASSED_SQL(""))} AS auto_window_passed
                          FROM kot_print_jobs WHERE id = ${jobId} FOR UPDATE`) as unknown as JobRow[];
    if (!j || !(PRE_DISPATCH as readonly string[]).includes(j.status)) return null;
    if (j.snapshot == null) {
      if (j.status !== "CREATED") return j.status;
      await tx`UPDATE kot_print_jobs SET status_reason = 'SNAPSHOT_PENDING' WHERE id = ${jobId} AND status_reason IS DISTINCT FROM 'SNAPSHOT_PENDING'`;
      return j.status;
    }
    let acceptedOn = j.accepted_on_device_id;
    if (j.job_kind === "AUTO_ACCEPT" && acceptedOn == null && j.orders_food_id != null) {
      const [f] = await tx`SELECT decision_device_id FROM orders_food WHERE id = ${Number(j.orders_food_id)}`;
      acceptedOn = (f?.decision_device_id as string | null) ?? null;
      if (acceptedOn) await tx`UPDATE kot_print_jobs SET accepted_on_device_id = ${acceptedOn} WHERE id = ${jobId}`;
    }
    const settings = await getSettings(tx, storeId);
    // Printer: the one a person or an earlier routing gave this job → the one chosen in the settings →
    // the most recently connected one. A printer that was only picked for being connected is picked
    // again if it has gone away; this runs before a claim, so never while the job is printing.
    const configured = configuredPrinterFor(j.tickets, settings);
    const current = j.target_printer_id != null ? Number(j.target_printer_id) : null;
    const fixed = current != null && (j.job_kind !== "AUTO_ACCEPT" || j.remote_approved_at != null || configured != null);
    let printerId = fixed ? current : configured;
    let noPrinterReason: "NO_PRINTER_CONNECTED" | null = null;
    if (printerId == null) {
      const picked = await pickConnectedPrinter(tx, storeId, { currentPrinterId: current, acceptedOnDeviceId: acceptedOn });
      printerId = picked ?? current;
      if (picked != null) await setActor(tx, { type: "SYSTEM", reason: "ROUTED_TO_LAST_CONNECTED_PRINTER" });
      if (printerId == null) {
        const [any] = await tx`SELECT 1 FROM store_printers p JOIN store_print_devices d ON d.id = p.host_device_pk
                               WHERE p.store_id = ${storeId} AND p.removed_at IS NULL AND d.revoked_at IS NULL LIMIT 1`;
        if (any) noPrinterReason = "NO_PRINTER_CONNECTED";
      }
    }
    const loaded = await loadPrinterForRoute(tx, storeId, printerId);
    const d = decideRoute({
      jobKind: j.job_kind,
      printer: loaded?.printer ?? null,
      acceptedOnDeviceId: acceptedOn,
      hasGrant: loaded?.granted ?? false,
      approvedOnce: j.remote_approved_at != null,
      autoWindowPassed: !!j.auto_window_passed,
    });
    await tx`UPDATE kot_print_jobs SET status = ${d.status}, status_reason = ${noPrinterReason ?? d.reason},
                    target_printer_id = ${d.printerId}, target_device_pk = ${d.devicePk},
                    routed_at = COALESCE(routed_at, now())
             WHERE id = ${jobId}`;
    return d.status;
  });
}

// ─── Device side: pending, claim, report ────────────────────────────────────

export async function pendingJobsForDevice(sql: Sql, actor: KotActor) {
  const devicePk = await ownDevice(sql, actor);
  const rows = await sql`SELECT id, job_kind, status, target_printer_id, created_at FROM kot_print_jobs
                         WHERE store_id = ${actor.storeId} AND target_device_pk = ${devicePk}
                           AND status IN ('CREATED', 'WAITING_FOR_DEVICE') AND snapshot IS NOT NULL
                           AND NOT ${sql.unsafe(AUTO_WINDOW_PASSED_SQL(""))}
                         ORDER BY created_at LIMIT 20`;
  await sql`UPDATE store_print_devices SET last_heartbeat_at = now() WHERE id = ${devicePk}`;
  // Ids only: the device picks the transport for the target printer, then claims for the content.
  return rows.map((r) => ({
    jobId: String(r.id),
    jobKind: r.job_kind as string,
    status: r.status as string,
    printerId: r.target_printer_id != null ? Number(r.target_printer_id) : null,
  }));
}

export type ClaimedJobDto = {
  jobId: string;
  claimGeneration: number;
  tickets: TicketKind[];
  pendingTickets: TicketKind[];
  snapshot: unknown;
  reprint: boolean;
  printerLocalKey: string;
  printerId: number;
  paperWidthMm: number;
  capabilities: unknown;
  /** Copies per ticket (automatic jobs only; a reprint or test prints one). */
  copies: Record<TicketKind, number>;
  leaseExpiresAt: string;
};

/** Atomic claim: only the routed host device, only a claimable job; advances the fencing token. */
export async function claimJob(sql: Sql, actor: KotActor, jobId: number): Promise<ClaimedJobDto | null> {
  const devicePk = await ownDevice(sql, actor);
  return sql.begin(async (tx) => {
    await setActor(tx, { type: "DEVICE", id: actor.deviceId, devicePk, reason: "CLAIMED" });
    const [j] = await tx`
      UPDATE kot_print_jobs SET status = 'CLAIMED', claim_generation = claim_generation + 1, claimed_by_device_pk = ${devicePk},
             lease_expires_at = now() + make_interval(secs => ${LEASE_CLAIM_SECONDS}), claimed_at = now(), status_reason = NULL
      WHERE id = ${jobId} AND store_id = ${actor.storeId} AND target_device_pk = ${devicePk}
        AND status IN ('CREATED', 'WAITING_FOR_DEVICE') AND snapshot IS NOT NULL
        AND NOT ${tx.unsafe(AUTO_WINDOW_PASSED_SQL(""))}
      RETURNING id, claim_generation, tickets, pending_tickets, snapshot, job_kind, target_printer_id, lease_expires_at`;
    if (!j) return null;
    const [p] = await tx`SELECT local_key, paper_width_mm, capabilities FROM store_printers WHERE id = ${j.target_printer_id}`;
    if (!p) throw new KotError(409, "printer_missing");
    await tx`INSERT INTO kot_print_job_attempts (job_id, attempt_no, claim_generation, device_pk, printer_id, initiated_by, tickets_requested)
             VALUES (${jobId}, (SELECT COALESCE(MAX(attempt_no), 0) + 1 FROM kot_print_job_attempts WHERE job_id = ${jobId}),
                     ${j.claim_generation}, ${devicePk}, ${j.target_printer_id}, ${`device:${actor.deviceId}`}, ${j.pending_tickets as string[]}::text[])`;
    const settings = j.job_kind === "AUTO_ACCEPT" ? await getSettings(tx, actor.storeId) : null;
    return {
      jobId: String(j.id),
      claimGeneration: Number(j.claim_generation),
      tickets: j.tickets as TicketKind[],
      pendingTickets: j.pending_tickets as TicketKind[],
      snapshot: j.snapshot,
      reprint: j.job_kind === "MANUAL_REPRINT",
      printerLocalKey: String(p.local_key),
      printerId: Number(j.target_printer_id),
      paperWidthMm: Number(p.paper_width_mm),
      capabilities: capabilityObject(p.capabilities),
      copies: { MANAGER: settings?.managerCopies ?? 1, KITCHEN: settings?.kitchenCopies ?? 1 },
      leaseExpiresAt: new Date(j.lease_expires_at as string).toISOString(),
    };
  });
}

export type DeviceReport =
  | { type: "DISPATCHING" }
  | { type: "TICKET_WRITTEN"; ticket: TicketKind }
  | {
      type: "FINISHED";
      outcome: "TRANSPORT_WRITE_COMPLETED" | "PRINTER_ACKNOWLEDGED" | "PARTIALLY_PRINTED" | "FAILED" | "OUTCOME_UNKNOWN";
      ticketsDone: TicketKind[];
      errorCode?: string;
      errorMessage?: string;
      warnings?: string[];
    }
  | { type: "RELEASE"; reason: "PRINTER_UNAVAILABLE" | "SNAPSHOT_INVALID" | "RENDER_FAILED"; errorCode?: string; errorMessage?: string };

export type ReportAck = { ok: true; status: string } | { ok: false; reason: "STALE_CLAIM" | "INVALID_TRANSITION" | "NOT_FOUND" };

const TICKETS: readonly TicketKind[] = ["MANAGER", "KITCHEN"];
const cleanTickets = (t: unknown): TicketKind[] =>
  Array.isArray(t) ? TICKETS.filter((k) => (t as unknown[]).includes(k)) : [];

/** Device progress. Every report is fenced on (device, claim generation). */
export async function reportJob(sql: Sql, actor: KotActor, jobId: number, claimGeneration: number, report: DeviceReport): Promise<ReportAck> {
  const devicePk = await ownDevice(sql, actor);
  return sql.begin(async (tx) => {
    await setActor(tx, {
      type: "DEVICE",
      id: actor.deviceId,
      devicePk,
      reason: report.type === "FINISHED" || report.type === "RELEASE" ? report.errorCode ?? report.type : report.type,
    });
    const [j] = await tx`SELECT id, status, claim_generation, claimed_by_device_pk, tickets, tickets_done, pending_tickets,
                                orders_core_id, store_id, job_kind, target_printer_id
                         FROM kot_print_jobs WHERE id = ${jobId} AND store_id = ${actor.storeId} FOR UPDATE`;
    if (!j) return { ok: false, reason: "NOT_FOUND" } as const;
    if (Number(j.claim_generation) !== claimGeneration || Number(j.claimed_by_device_pk) !== devicePk) {
      return { ok: false, reason: "STALE_CLAIM" } as const;
    }
    const tickets = cleanTickets(j.tickets);
    const attempt = (f: {
      state?: string;
      ticketsDone?: TicketKind[];
      errorCode?: string | null;
      errorMessage?: string | null;
      dispatchStarted?: boolean;
      finished?: boolean;
    }) =>
      tx`UPDATE kot_print_job_attempts SET
           transport_state = COALESCE(${f.state ?? null}::text, transport_state),
           tickets_done = COALESCE(${f.ticketsDone ?? null}::text[], tickets_done),
           error_code = COALESCE(${f.errorCode ?? null}::text, error_code),
           error_message = COALESCE(${f.errorMessage ?? null}::text, error_message),
           dispatch_started_at = CASE WHEN ${!!f.dispatchStarted}::boolean THEN now() ELSE dispatch_started_at END,
           finished_at = CASE WHEN ${!!f.finished}::boolean THEN now() ELSE finished_at END
         WHERE job_id = ${jobId} AND claim_generation = ${claimGeneration}`;

    switch (report.type) {
      case "DISPATCHING": {
        if (j.status !== "CLAIMED") return { ok: false, reason: "STALE_CLAIM" } as const;
        await tx`UPDATE kot_print_jobs SET status = 'DISPATCHING', dispatch_started_at = now(),
                        lease_expires_at = now() + make_interval(secs => ${LEASE_DISPATCH_SECONDS})
                 WHERE id = ${jobId}`;
        await attempt({ state: "DISPATCHING", dispatchStarted: true });
        return { ok: true, status: "DISPATCHING" } as const;
      }
      case "TICKET_WRITTEN": {
        if (j.status !== "DISPATCHING") return { ok: false, reason: "STALE_CLAIM" } as const;
        if (!TICKETS.includes(report.ticket)) return { ok: false, reason: "INVALID_TRANSITION" } as const;
        const done = cleanTickets([...(j.tickets_done as string[]), report.ticket]);
        await tx`UPDATE kot_print_jobs SET tickets_done = ${done}::text[], pending_tickets = ${tickets.filter((t) => !done.includes(t))}::text[],
                        lease_expires_at = now() + make_interval(secs => ${LEASE_DISPATCH_SECONDS})
                 WHERE id = ${jobId}`;
        await attempt({ ticketsDone: done });
        return { ok: true, status: "DISPATCHING" } as const;
      }
      case "RELEASE": {
        if (j.status !== "CLAIMED") return { ok: false, reason: "INVALID_TRANSITION" } as const;
        const next = report.reason === "PRINTER_UNAVAILABLE" ? "WAITING_FOR_PRINTER" : "FAILED";
        await tx`UPDATE kot_print_jobs SET status = ${next}, status_reason = ${(report.errorCode ?? report.reason).slice(0, 64)},
                        lease_expires_at = NULL, finished_at = CASE WHEN ${next} = 'FAILED' THEN now() END
                 WHERE id = ${jobId}`;
        await attempt({
          state: next === "FAILED" ? "FAILED" : "RELEASED_BEFORE_DISPATCH",
          errorCode: (report.errorCode ?? report.reason).slice(0, 64),
          errorMessage: report.errorMessage?.slice(0, 300) ?? null,
          finished: true,
        });
        if (next === "WAITING_FOR_PRINTER" && j.target_printer_id != null) {
          await tx`UPDATE store_printers SET status = 'ERROR', status_detail = ${(report.errorCode ?? "UNAVAILABLE").slice(0, 64)}, updated_at = now()
                   WHERE id = ${j.target_printer_id}`;
        }
        return { ok: true, status: next } as const;
      }
      case "FINISHED": {
        const done = cleanTickets([...(j.tickets_done as string[]), ...cleanTickets(report.ticketsDone)]);
        const all = tickets.every((t) => done.includes(t));
        const complete = report.outcome === "TRANSPORT_WRITE_COMPLETED" || report.outcome === "PRINTER_ACKNOWLEDGED";
        if (j.status === "OUTCOME_UNKNOWN") {
          // A late report from the claim the sweep gave up on. Full evidence is recorded at the same
          // strength as a timely report: "sent, not confirmed" stays that until a person confirms;
          // only a printer acknowledgement completes the job.
          await tx`UPDATE kot_print_jobs SET tickets_done = ${done}::text[], pending_tickets = ${tickets.filter((t) => !done.includes(t))}::text[] WHERE id = ${jobId}`;
          if (complete && all) {
            await setActor(tx, { type: "DEVICE", id: actor.deviceId, devicePk, reason: "LATE_DEVICE_REPORT" });
            await tx`UPDATE kot_print_jobs SET status = ${report.outcome}, status_reason = 'LATE_DEVICE_REPORT', finished_at = now() WHERE id = ${jobId}`;
            if (report.outcome === "PRINTER_ACKNOWLEDGED") await tx`UPDATE kot_print_jobs SET status = 'COMPLETED' WHERE id = ${jobId}`;
            await attempt({ state: report.outcome, ticketsDone: done, finished: true });
            await markPrinted(tx, j, devicePk);
            return { ok: true, status: report.outcome === "PRINTER_ACKNOWLEDGED" ? "COMPLETED" : report.outcome } as const;
          }
          return { ok: true, status: "OUTCOME_UNKNOWN" } as const;
        }
        if (j.status !== "DISPATCHING") return { ok: false, reason: "INVALID_TRANSITION" } as const;
        if (complete && !all) return { ok: false, reason: "INVALID_TRANSITION" } as const;
        if (report.outcome === "FAILED" && done.length > 0) return { ok: false, reason: "INVALID_TRANSITION" } as const;
        if (report.outcome === "PARTIALLY_PRINTED" && (done.length === 0 || all)) return { ok: false, reason: "INVALID_TRANSITION" } as const;
        await tx`UPDATE kot_print_jobs SET status = ${report.outcome}, tickets_done = ${done}::text[],
                        pending_tickets = ${tickets.filter((t) => !done.includes(t))}::text[],
                        status_reason = ${report.errorCode?.slice(0, 64) ?? null}, lease_expires_at = NULL, finished_at = now()
                 WHERE id = ${jobId}`;
        await attempt({
          state: report.outcome === "PARTIALLY_PRINTED" ? "PARTIAL" : report.outcome,
          ticketsDone: done,
          errorCode: report.errorCode?.slice(0, 64) ?? null,
          errorMessage:
            [report.errorMessage, report.warnings?.length ? `warnings: ${report.warnings.join(",")}` : null]
              .filter(Boolean)
              .join(" | ")
              .slice(0, 300) || null,
          finished: true,
        });
        if (complete) {
          if (report.outcome === "PRINTER_ACKNOWLEDGED") {
            await tx`UPDATE kot_print_jobs SET status = 'COMPLETED' WHERE id = ${jobId}`;
          }
          await markPrinted(tx, j, devicePk);
        }
        return { ok: true, status: report.outcome === "PRINTER_ACKNOWLEDGED" ? "COMPLETED" : report.outcome } as const;
      }
    }
  });
}

/** Success bookkeeping: device + printer timestamps, and the existing KOT print audit (best effort). */
async function markPrinted(tx: TransactionSql, j: Record<string, unknown>, devicePk: number) {
  await tx`UPDATE store_print_devices SET last_print_at = now() WHERE id = ${devicePk}`;
  if (j.target_printer_id != null) {
    await tx`UPDATE store_printers SET last_success_at = now(), status = 'CONNECTED',
                    last_connected_at = CASE WHEN status <> 'CONNECTED' OR last_connected_at IS NULL THEN now() ELSE last_connected_at END
             WHERE id = ${j.target_printer_id as string}`;
  }
  if (j.orders_core_id == null) return;
  // order_pickup_tokens / order_kot_print_events predate this engine; keep their counters in step.
  // Best effort inside a savepoint: a missing legacy table must not undo the print result.
  await tx
    .savepoint(async (sp) => {
    const [tok] = await sp`UPDATE order_pickup_tokens SET last_kot_printed_at = now(), kot_print_count = COALESCE(kot_print_count, 0) + 1,
                                  updated_at = now()
                           WHERE order_id = ${j.orders_core_id as string} RETURNING id, kot_number, kot_version`;
    if (tok) {
      await sp`INSERT INTO order_kot_print_events (order_id, store_id, token_id, kot_number, printed_by, print_channel, kot_version)
               VALUES (${j.orders_core_id as string}, ${j.store_id as string}, ${tok.id}, ${tok.kot_number ?? null},
                       ${`kot_engine:${j.job_kind as string}`}, 'kot_engine', ${Number(tok.kot_version ?? 1) || 1})`;
    }
    })
    .catch(() => undefined);
}

// ─── People's actions ───────────────────────────────────────────────────────

async function lockJob(tx: Tx, storeId: number, jobId: number) {
  const [j] = await tx`SELECT id, status, job_kind, tickets, tickets_done, orders_core_id, orders_food_id, snapshot, target_printer_id
                       FROM kot_print_jobs WHERE id = ${jobId} AND store_id = ${storeId} FOR UPDATE`;
  if (!j) throw new KotError(404, "job_not_found");
  return j;
}

/** WAITING_FOR_APPROVAL → print once, or always allow this printer's device. */
export async function approveRemotePrint(sql: Sql, actor: KotActor, jobId: number, mode: "ONCE" | "ALWAYS") {
  requireManager(actor);
  await sql.begin(async (tx) => {
    await setActor(tx, { type: "USER", id: userActorId(actor), reason: mode === "ALWAYS" ? "APPROVED_ALWAYS" : "APPROVED_ONCE" });
    const j = await lockJob(tx, actor.storeId, jobId);
    if (j.status !== "WAITING_FOR_APPROVAL") throw new KotError(409, "job_not_waiting_for_approval");
    await tx`UPDATE kot_print_jobs SET remote_approved_by = ${userActorId(actor)}, remote_approved_at = now(), status = 'CREATED', status_reason = NULL
             WHERE id = ${jobId}`;
    if (mode === "ALWAYS") {
      const [p] = await tx`SELECT host_device_pk FROM store_printers WHERE id = ${j.target_printer_id}`;
      if (p) {
        await tx`INSERT INTO store_print_remote_grants (store_id, device_pk, granted_by_user, granted_by_role, granted_by_staff)
                 VALUES (${actor.storeId}, ${p.host_device_pk}, ${actor.userSub}, ${actor.role}, ${actor.staffId})
                 ON CONFLICT (store_id, device_pk) WHERE revoked_at IS NULL DO NOTHING`;
      }
    }
  });
  await routeJob(sql, jobId);
  return { ok: true };
}

/** Cancel a job that has not been sent to a printer. */
export async function cancelJob(sql: Sql, actor: KotActor, jobId: number) {
  requireManager(actor);
  return sql.begin(async (tx) => {
    await setActor(tx, { type: "USER", id: userActorId(actor), reason: "MANAGER_CANCELLED" });
    const j = await lockJob(tx, actor.storeId, jobId);
    if (!["CREATED", "WAITING_FOR_PRINTER", "WAITING_FOR_DEVICE", "WAITING_FOR_APPROVAL", "CLAIMED"].includes(j.status as string)) {
      throw new KotError(409, "job_already_sent_to_printer");
    }
    await tx`UPDATE kot_print_jobs SET status = 'CANCELLED_BEFORE_DISPATCH', status_reason = 'MANAGER_CANCELLED', finished_at = now(), lease_expires_at = NULL
             WHERE id = ${jobId}`;
    return { ok: true };
  });
}

function canReprint(actor: KotActor, settings: PrintSettings) {
  return isManager(actor) || settings.staffCanReprint;
}

/**
 * Retry a job that FAILED, PARTIALLY_PRINTED or has an OUTCOME_UNKNOWN. Only the tickets not
 * recorded as printed are sent again. When paper may already have come out (partial / unknown),
 * the caller must acknowledge the duplicate risk.
 */
export async function retryJob(sql: Sql, actor: KotActor, jobId: number, opts: { acknowledgeDuplicateRisk?: boolean; printerId?: number | null; useConfiguredPrinter?: boolean }) {
  const settings = await getSettings(sql, actor.storeId);
  if (!canReprint(actor, settings)) throw new KotError(403, "reprint_not_allowed");
  await sql.begin(async (tx) => {
    await setActor(tx, { type: "USER", id: userActorId(actor), reason: "MANUAL_RETRY" });
    const j = await lockJob(tx, actor.storeId, jobId);
    const status = j.status as string;
    if (!["FAILED", "PARTIALLY_PRINTED", "OUTCOME_UNKNOWN", "WAITING_FOR_PRINTER", "WAITING_FOR_DEVICE"].includes(status)) {
      throw new KotError(409, "job_not_retryable");
    }
    const mayDuplicate = status === "PARTIALLY_PRINTED" || status === "OUTCOME_UNKNOWN";
    if (mayDuplicate && opts.acknowledgeDuplicateRisk !== true) throw new KotError(409, "duplicate_risk_not_acknowledged");
    const tickets = cleanTickets(j.tickets);
    const done = cleanTickets(j.tickets_done);
    const pending = tickets.filter((t) => !done.includes(t));
    if (pending.length === 0) throw new KotError(409, "nothing_left_to_print");
    let target = j.target_printer_id;
    if (opts.printerId != null) {
      const [p] = await tx`SELECT id FROM store_printers WHERE id = ${opts.printerId} AND store_id = ${actor.storeId} AND removed_at IS NULL`;
      if (!p) throw new KotError(400, "printer_not_available");
      target = p.id;
    } else if (opts.useConfiguredPrinter) {
      // The printer the settings give this ticket now (the manual way off a printer that is away).
      const chosen = configuredPrinterFor(tickets, settings) ?? (await pickConnectedPrinter(tx, actor.storeId));
      if (chosen == null && target == null) throw new KotError(409, "no_printer");
      target = chosen ?? target;
    }
    // A person chose to print again: a retry is approved for the printer it targets.
    await tx`UPDATE kot_print_jobs SET status = 'CREATED', status_reason = ${mayDuplicate ? "RETRY_DUPLICATE_RISK_ACKNOWLEDGED" : "RETRY"},
                    pending_tickets = ${pending}::text[], target_printer_id = ${target}, target_device_pk = NULL,
                    remote_approved_by = ${userActorId(actor)}, remote_approved_at = now(), lease_expires_at = NULL, finished_at = NULL
             WHERE id = ${jobId}`;
  });
  await routeJob(sql, jobId);
  return { ok: true };
}

/**
 * Manual print / reprint: always a NEW MANUAL_REPRINT job (labelled REPRINT on paper), never an
 * automatic one. Reuses the original job's snapshot so the reprint shows what was accepted.
 * `requestId` (client generated) makes a double tap create one job.
 */
export async function reprintOrder(
  sql: Sql,
  actor: KotActor,
  input: { ordersFoodId: number; requestId: string; tickets?: TicketKind[]; printerId?: number | null },
) {
  const settings = await getSettings(sql, actor.storeId);
  if (!canReprint(actor, settings)) throw new KotError(403, "reprint_not_allowed");
  if (!/^[A-Za-z0-9-]{8,64}$/.test(input.requestId)) throw new KotError(400, "invalid_request_id");
  const tickets = cleanTickets(input.tickets?.length ? input.tickets : ["MANAGER", "KITCHEN"]);
  if (tickets.length === 0) throw new KotError(400, "no_tickets");
  const [food] = await sql`SELECT id, order_id, core_order_id FROM orders_food WHERE id = ${input.ordersFoodId} AND merchant_store_id = ${actor.storeId}`;
  if (!food) throw new KotError(404, "order_not_found");
  const coreId = food.order_id != null
    ? Number(food.order_id)
    : Number((await sql`SELECT id FROM orders_core WHERE order_id = ${food.core_order_id} LIMIT 1`)[0]?.id ?? 0) || null;
  if (!coreId) throw new KotError(404, "order_not_found");
  // One job per printer: with separate ticket printers a full reprint goes to both of them.
  const printerFor = async (t: readonly TicketKind[]) =>
    input.printerId ?? configuredPrinterFor(t, settings) ?? (await pickConnectedPrinter(sql, actor.storeId));
  const perTicket = await Promise.all(tickets.map((t) => printerFor([t])));
  const separate = tickets.length === 2 && perTicket[0] !== perTicket[1];
  const parts = separate
    ? tickets.map((t, i) => ({ tickets: [t], printerId: perTicket[i]!, suffix: i === 0 ? "" : `:${t.toLowerCase()}` }))
    : [{ tickets, printerId: perTicket[0]!, suffix: "" }];
  if (parts.some((p) => p.printerId == null)) throw new KotError(409, "no_printer");

  const [orig] = await sql`SELECT id, snapshot FROM kot_print_jobs WHERE orders_core_id = ${coreId} AND job_kind = 'AUTO_ACCEPT'
                           ORDER BY (snapshot IS NULL), id LIMIT 1`;
  const jobIds = await sql.begin(async (tx) => {
    await setActor(tx, { type: "USER", id: userActorId(actor), reason: "MANUAL_REPRINT" });
    const ids: number[] = [];
    for (const part of parts) {
      const idem = `manual:${actor.storeId}:${input.requestId}${part.suffix}`;
      const [row] = await tx`
        INSERT INTO kot_print_jobs (store_id, orders_core_id, orders_food_id, job_kind, trigger_source, idempotency_key, reprint_of_job_id,
                                    tickets, pending_tickets, snapshot, snapshot_version, snapshot_at, target_printer_id,
                                    requested_by_user, requested_by_role, requested_by_staff)
        VALUES (${actor.storeId}, ${coreId}, ${input.ordersFoodId}, 'MANUAL_REPRINT', 'manual', ${idem}, ${orig?.id ?? null},
                ${part.tickets}::text[], ${part.tickets}::text[], ${orig?.snapshot ? JSON.stringify(orig.snapshot) : null}::text::jsonb,
                ${orig?.snapshot ? 1 : null}::int, CASE WHEN ${!!orig?.snapshot}::boolean THEN now() END, ${part.printerId},
                ${actor.userSub}, ${actor.role}, ${actor.staffId})
        ON CONFLICT (idempotency_key) DO NOTHING
        RETURNING id`;
      if (row) {
        ids.push(Number(row.id));
        continue;
      }
      const [existing] = await tx`SELECT id FROM kot_print_jobs WHERE idempotency_key = ${idem} AND store_id = ${actor.storeId}`;
      if (!existing) throw new KotError(409, "request_id_conflict");
      ids.push(Number(existing.id));
    }
    return ids;
  });
  for (const id of jobIds) await routeJob(sql, id);
  return { jobId: String(jobIds[0]), jobIds: jobIds.map(String) };
}

/** A person confirms the paper is fine (after an unconfirmed or failed outcome). */
export async function confirmPrinted(sql: Sql, actor: KotActor, jobId: number) {
  return sql.begin(async (tx) => {
    await setActor(tx, { type: "USER", id: userActorId(actor), reason: "CONFIRMED_PRINTED_BY_STAFF" });
    const j = await lockJob(tx, actor.storeId, jobId);
    if (!["TRANSPORT_WRITE_COMPLETED", "PRINTER_ACKNOWLEDGED", "PARTIALLY_PRINTED", "FAILED", "OUTCOME_UNKNOWN"].includes(j.status as string)) {
      throw new KotError(409, "job_not_confirmable");
    }
    const tickets = cleanTickets(j.tickets);
    await tx`UPDATE kot_print_jobs SET status = 'COMPLETED', status_reason = 'CONFIRMED_PRINTED_BY_STAFF',
                    tickets_done = ${tickets}::text[], pending_tickets = '{}', finished_at = COALESCE(finished_at, now())
             WHERE id = ${jobId}`;
    return { ok: true };
  });
}

// ─── History (no ticket content: snapshots go only to the claiming device) ──

export async function listJobs(sql: Sql, storeId: number, opts: { limit?: number; status?: "ACTIVE" | "ATTENTION" | "ALL"; ordersFoodId?: number | null } = {}) {
  const limit = Math.max(1, Math.min(100, opts.limit ?? 50));
  const filter = opts.status ?? "ALL";
  const rows = await sql`
    SELECT j.id, j.job_kind, j.status, j.status_reason, j.tickets, j.tickets_done, j.pending_tickets, j.orders_core_id, j.orders_food_id,
           j.reprint_of_job_id, j.created_at, j.finished_at, j.claim_generation, j.target_printer_id,
           p.display_name AS printer_name, p.connection_type AS transport, d.device_name AS device_name,
           j.snapshot->'order'->>'publicOrderId' AS public_order_id, j.snapshot->'order'->>'kotNumber' AS kot_number,
           (SELECT count(*)::int FROM kot_print_job_attempts a WHERE a.job_id = j.id) AS attempts
    FROM kot_print_jobs j
    LEFT JOIN store_printers p ON p.id = j.target_printer_id
    LEFT JOIN store_print_devices d ON d.id = j.target_device_pk
    WHERE j.store_id = ${storeId}
      AND (${opts.ordersFoodId ?? null}::bigint IS NULL OR j.orders_food_id = ${opts.ordersFoodId ?? null}::bigint)
      AND (${filter} = 'ALL'
           OR (${filter} = 'ACTIVE' AND j.status IN ('CREATED','WAITING_FOR_PRINTER','WAITING_FOR_DEVICE','WAITING_FOR_APPROVAL','CLAIMED','DISPATCHING'))
           OR (${filter} = 'ATTENTION' AND j.status IN ('PARTIALLY_PRINTED','FAILED','OUTCOME_UNKNOWN','WAITING_FOR_APPROVAL','WAITING_FOR_PRINTER')))
    ORDER BY j.created_at DESC
    LIMIT ${limit}`;
  return rows.map((r) => ({
    id: String(r.id),
    kind: r.job_kind as string,
    status: r.status as string,
    statusReason: (r.status_reason as string | null) ?? null,
    tickets: r.tickets as string[],
    ticketsDone: r.tickets_done as string[],
    pendingTickets: r.pending_tickets as string[],
    ordersCoreId: r.orders_core_id != null ? Number(r.orders_core_id) : null,
    ordersFoodId: r.orders_food_id != null ? Number(r.orders_food_id) : null,
    publicOrderId: (r.public_order_id as string | null) ?? null,
    kotNumber: (r.kot_number as string | null) ?? null,
    reprintOfJobId: r.reprint_of_job_id != null ? String(r.reprint_of_job_id) : null,
    printerId: r.target_printer_id != null ? Number(r.target_printer_id) : null,
    printerName: (r.printer_name as string | null) ?? null,
    transport: (r.transport as string | null) ?? null,
    deviceName: (r.device_name as string | null) ?? null,
    attempts: Number(r.attempts),
    createdAt: new Date(r.created_at as string).toISOString(),
    finishedAt: r.finished_at ? new Date(r.finished_at as string).toISOString() : null,
  }));
}

export async function jobEvents(sql: Sql, storeId: number, jobId: number) {
  const rows = await sql`SELECT prev_status, new_status, claim_generation, actor_type, device_pk, reason, at
                         FROM kot_print_job_events WHERE job_id = ${jobId} AND store_id = ${storeId} ORDER BY id LIMIT 200`;
  return rows.map((r) => ({
    from: (r.prev_status as string | null) ?? null,
    to: r.new_status as string,
    claimGeneration: Number(r.claim_generation),
    actor: r.actor_type as string,
    deviceId: r.device_pk != null ? Number(r.device_pk) : null,
    reason: (r.reason as string | null) ?? null,
    at: new Date(r.at as string).toISOString(),
  }));
}

/** Every time a device took the job: when, on which device and printer, what printed, why it stopped. No order content. */
export async function jobAttempts(sql: Sql, storeId: number, jobId: number) {
  const rows = await sql`
    SELECT a.attempt_no, a.device_pk, d.device_name, a.printer_id, p.display_name AS printer_name, p.connection_type AS transport,
           a.tickets_requested, a.tickets_done, a.transport_state, a.error_code, a.error_message,
           a.started_at, a.dispatch_started_at, a.finished_at
    FROM kot_print_job_attempts a
    JOIN kot_print_jobs j ON j.id = a.job_id AND j.store_id = ${storeId}
    LEFT JOIN store_print_devices d ON d.id = a.device_pk
    LEFT JOIN store_printers p ON p.id = a.printer_id
    WHERE a.job_id = ${jobId} ORDER BY a.attempt_no LIMIT 50`;
  const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
  return rows.map((r) => ({
    attemptNo: Number(r.attempt_no),
    deviceId: r.device_pk != null ? Number(r.device_pk) : null,
    deviceName: (r.device_name as string | null) ?? null,
    printerId: r.printer_id != null ? Number(r.printer_id) : null,
    printerName: (r.printer_name as string | null) ?? null,
    transport: (r.transport as string | null) ?? null,
    ticketsRequested: r.tickets_requested as string[],
    ticketsDone: r.tickets_done as string[],
    state: r.transport_state as string,
    errorCode: (r.error_code as string | null) ?? null,
    errorMessage: (r.error_message as string | null) ?? null,
    claimedAt: iso(r.started_at),
    sendStartedAt: iso(r.dispatch_started_at),
    finishedAt: iso(r.finished_at),
  }));
}

export async function queueSummary(sql: Sql, storeId: number) {
  const [r] = await sql`SELECT
      count(*) FILTER (WHERE status = 'WAITING_FOR_PRINTER')::int AS waiting_for_printer,
      count(*) FILTER (WHERE status = 'WAITING_FOR_DEVICE')::int AS waiting_for_device,
      count(*) FILTER (WHERE status = 'WAITING_FOR_APPROVAL')::int AS waiting_for_approval,
      count(*) FILTER (WHERE status IN ('PARTIALLY_PRINTED','FAILED','OUTCOME_UNKNOWN'))::int AS needs_attention
    FROM kot_print_jobs WHERE store_id = ${storeId} AND created_at > now() - interval '2 days'`;
  return {
    waitingForPrinter: Number(r?.waiting_for_printer ?? 0),
    waitingForDevice: Number(r?.waiting_for_device ?? 0),
    waitingForApproval: Number(r?.waiting_for_approval ?? 0),
    needsAttention: Number(r?.needs_attention ?? 0),
  };
}

// ─── Sweep ──────────────────────────────────────────────────────────────────

export type SweepResult = { reconciled: number; cancelled: number; leaseReleased: number; leaseUnknown: number; routed: number };

export async function runKotSweep(
  sql: Sql,
  opts: { routeLimit?: number; now?: Date; storeIds?: number[] | null } = {},
): Promise<SweepResult> {
  const out: SweepResult = { reconciled: 0, cancelled: 0, leaseReleased: 0, leaseUnknown: 0, routed: 0 };
  // Stores served (KOT_PRINT_STORES): null = all. Recorded with the heartbeat for the trigger.
  const storeIds = opts.storeIds !== undefined ? opts.storeIds : kotPrintStoreIds();

  // 0. Liveness. The acceptance trigger records jobs only while this row is recent, and the
  //    reconcile below repairs only acceptances since alive_since, so a period with the engine off
  //    (flag off, or backend down over ENGINE_ALIVE_MINUTES) leaves nothing that could print later.
  await sql`
    INSERT INTO kot_print_engine_state AS e (id, last_sweep_at, alive_since, store_ids)
    VALUES (true, now(), now(), ${storeIds}::bigint[])
    ON CONFLICT (id) DO UPDATE SET
      alive_since = CASE WHEN e.last_sweep_at < now() - make_interval(mins => ${ENGINE_ALIVE_MINUTES}) THEN now() ELSE e.alive_since END,
      last_sweep_at = now(),
      store_ids = EXCLUDED.store_ids`;

  // 1. Reconcile: an accepted order without its automatic job (trigger failed or was absent).
  //    Same rules as the trigger; ON CONFLICT keeps it one job per order. Only orders accepted
  //    after the store's print settings last changed: turning automatic printing on must not
  //    print the KOTs of orders accepted while it was off. Likewise only since the engine came
  //    alive, and only orders the kitchen has not finished (READY_FOR_PICKUP and later are cancelled
  //    in step 2 anyway).
  const rec = await sql`
    INSERT INTO kot_print_jobs (store_id, orders_core_id, orders_food_id, job_kind, trigger_source, idempotency_key, tickets, pending_tickets)
    SELECT f.merchant_store_id, oc.id, f.id, 'AUTO_ACCEPT', 'reconciler', t.idem, t.tickets, t.tickets
    FROM orders_food f
    JOIN orders_core oc ON oc.id = COALESCE(f.order_id, (SELECT c.id FROM orders_core c WHERE c.order_id = f.core_order_id LIMIT 1))
    JOIN merchant_stores ms ON ms.id = f.merchant_store_id
    LEFT JOIN store_print_settings s ON s.store_id = f.merchant_store_id
    -- Two printers → one job per ticket (0683; before it the JSON keys are absent and this is false).
    CROSS JOIN LATERAL (SELECT COALESCE(s.manager_ticket_enabled AND s.kitchen_ticket_enabled, true)
        AND COALESCE(to_jsonb(s)->>'manager_printer_id', s.default_printer_id::text)
            IS DISTINCT FROM COALESCE(to_jsonb(s)->>'kitchen_printer_id', s.default_printer_id::text) AS split) x
    CROSS JOIN LATERAL (
        SELECT 'auto:' || oc.id AS idem,
               CASE WHEN x.split THEN ARRAY['MANAGER']::text[] ELSE ARRAY_REMOVE(ARRAY[
                 CASE WHEN COALESCE(s.manager_ticket_enabled, true) THEN 'MANAGER' END,
                 CASE WHEN COALESCE(s.kitchen_ticket_enabled, true) THEN 'KITCHEN' END]::text[], NULL) END AS tickets
        UNION ALL
        SELECT 'auto:' || oc.id || ':kitchen', ARRAY['KITCHEN']::text[] WHERE x.split) t
    WHERE f.accepted_at > now() - make_interval(mins => ${RECONCILE_WINDOW_MINUTES})
      AND upper(btrim(f.order_status)) IN ('ACCEPTED', 'PREPARING')
      AND f.accepted_at >= (SELECT e.alive_since FROM kot_print_engine_state e WHERE e.id)
      AND (SELECT e.store_ids IS NULL OR f.merchant_store_id = ANY (e.store_ids) FROM kot_print_engine_state e WHERE e.id)
      AND COALESCE(s.auto_print_enabled, true)
      AND (s.updated_at IS NULL OR s.updated_at < f.accepted_at)
      AND NOT EXISTS (SELECT 1 FROM kot_print_jobs j WHERE j.orders_core_id = oc.id AND j.job_kind = 'AUTO_ACCEPT')
    LIMIT 200
    ON CONFLICT DO NOTHING
    RETURNING id`;
  out.reconciled = rec.length;

  await sql.begin(async (tx) => {
    // 2. Orders that ended, or moved past the kitchen, before their KOT was sent: cancel the unsent
    //    automatic job. Sent, partial and unknown jobs are never touched (their truth stays).
    await setActor(tx, { type: "SYSTEM", reason: "ORDER_ENDED" });
    const c = await tx`
      UPDATE kot_print_jobs j SET status = 'CANCELLED_BEFORE_DISPATCH',
             status_reason = CASE upper(btrim(f.order_status))
                               WHEN 'CANCELLED' THEN 'ORDER_CANCELLED'
                               WHEN 'READY_FOR_PICKUP' THEN 'ORDER_PROGRESSED'
                               WHEN 'OUT_FOR_DELIVERY' THEN 'ORDER_PROGRESSED'
                               ELSE 'ORDER_FINISHED' END,
             finished_at = now(), lease_expires_at = NULL
      FROM orders_food f
      WHERE f.id = j.orders_food_id AND j.job_kind = 'AUTO_ACCEPT'
        AND j.status IN ('CREATED', 'WAITING_FOR_PRINTER', 'WAITING_FOR_DEVICE', 'WAITING_FOR_APPROVAL')
        AND upper(btrim(f.order_status)) = ANY(${[...ORDER_ENDED_STATUSES]}::text[])
      RETURNING j.id`;
    out.cancelled = c.length;

    // 3. Leases. A claim that expired before dispatch is safe to hand out again; a dispatch that went
    //    silent may have printed, so it becomes OUTCOME_UNKNOWN and waits for a person.
    await setActor(tx, { type: "SYSTEM", reason: "LEASE_EXPIRED" });
    const rel = await tx`
      UPDATE kot_print_jobs SET status = 'CREATED', status_reason = 'LEASE_EXPIRED', lease_expires_at = NULL
      WHERE status = 'CLAIMED' AND lease_expires_at < now() RETURNING id, claim_generation`;
    for (const r of rel) {
      await tx`UPDATE kot_print_job_attempts SET transport_state = 'RELEASED_BEFORE_DISPATCH', error_code = 'LEASE_EXPIRED', finished_at = now()
               WHERE job_id = ${r.id} AND claim_generation = ${r.claim_generation} AND finished_at IS NULL`;
    }
    out.leaseReleased = rel.length;
    const unk = await tx`
      UPDATE kot_print_jobs SET status = 'OUTCOME_UNKNOWN', status_reason = 'DEVICE_SILENT_DURING_PRINT', lease_expires_at = NULL, finished_at = now()
      WHERE status = 'DISPATCHING' AND lease_expires_at < now() RETURNING id, claim_generation`;
    for (const r of unk) {
      await tx`UPDATE kot_print_job_attempts SET transport_state = 'OUTCOME_UNKNOWN', error_code = 'DEVICE_SILENT_DURING_PRINT', finished_at = now()
               WHERE job_id = ${r.id} AND claim_generation = ${r.claim_generation} AND finished_at IS NULL`;
    }
    out.leaseUnknown = unk.length;
  });

  // 4. Route what is not claimable yet (bounded per tick; snapshots read the order).
  const toRoute = await sql`
    SELECT j.id FROM kot_print_jobs j
    LEFT JOIN store_print_devices d ON d.id = j.target_device_pk
    CROSS JOIN LATERAL (SELECT
        EXISTS (SELECT 1 FROM store_print_settings s WHERE s.store_id = j.store_id
                  AND COALESCE(s.default_printer_id::text, to_jsonb(s)->>'manager_printer_id', to_jsonb(s)->>'kitchen_printer_id') IS NOT NULL) AS chosen,
        EXISTS (SELECT 1 FROM store_printers p JOIN store_print_devices d ON d.id = p.host_device_pk
                WHERE p.store_id = j.store_id AND ${sql.unsafe(CONNECTED_PRINTER_SQL)}) AS connected) c
    WHERE (j.status = 'CREATED' AND (j.snapshot IS NULL OR j.target_device_pk IS NULL))
       OR (j.status = 'CREATED' AND d.last_heartbeat_at < now() - make_interval(secs => ${DEVICE_FRESH_SECONDS}))
       OR (j.status = 'WAITING_FOR_DEVICE' AND d.last_heartbeat_at > now() - make_interval(secs => ${DEVICE_FRESH_SECONDS}))
       -- No printer yet: one has been chosen since, or one is connected now.
       OR (j.status = 'WAITING_FOR_PRINTER' AND j.target_printer_id IS NULL AND (c.chosen OR c.connected))
       -- Picked only for being connected, and gone again before anything was sent: pick another one.
       OR (j.status IN ('WAITING_FOR_PRINTER', 'WAITING_FOR_DEVICE') AND j.target_printer_id IS NOT NULL AND j.job_kind = 'AUTO_ACCEPT'
           AND j.remote_approved_at IS NULL AND NOT c.chosen AND c.connected)
       OR (j.status = 'WAITING_FOR_APPROVAL' AND j.status_reason IS DISTINCT FROM 'AUTO_PRINT_WINDOW_PASSED' AND EXISTS (
             SELECT 1 FROM store_print_remote_grants g WHERE g.store_id = j.store_id AND g.device_pk = j.target_device_pk AND g.revoked_at IS NULL))
       OR (j.status IN ('CREATED', 'WAITING_FOR_DEVICE') AND ${sql.unsafe(AUTO_WINDOW_PASSED_SQL("j."))})
    ORDER BY j.created_at
    LIMIT ${Math.max(1, Math.min(100, opts.routeLimit ?? 25))}`;
  for (const r of toRoute) {
    try {
      if (await routeJob(sql, Number(r.id), opts.now)) out.routed += 1;
    } catch {
      /* one bad job must not stop the sweep; it is retried next tick */
    }
  }
  return out;
}

// ─── Test print ─────────────────────────────────────────────────────────────

/** Synthetic ticket content for a test print; clearly marked, no customer data. */
export function testPrintSnapshot(storeName: string | null, now: Date) {
  return {
    v: 1 as const,
    builtAt: now.toISOString(),
    store: { name: storeName ? `${storeName} - TEST PRINT` : "TEST PRINT", address: "Test print - not an order" },
    order: {
      ordersCoreId: 1,
      ordersFoodId: null,
      publicOrderId: "TEST-PRINT",
      crn: "0000",
      kotNumber: "TEST",
      orderType: "self_pickup",
      placedAt: now.toISOString(),
      acceptedAt: now.toISOString(),
      scheduledSummary: null,
      vegNonVeg: null,
      customerName: "Test print",
    },
    items: [
      { name: "Test item one", quantity: 1, variants: ["Regular"], addons: [], notes: ["This is a test print"] },
      { name: "Test item two with a long name that wraps onto a second line", quantity: 2, variants: [], addons: [{ name: "Extra", quantity: null }], notes: [] },
    ],
    orderNotes: ["Test print: if you can read this, the printer works."],
    packaging: null,
    contact: { customerPhone: null },
    handover: { selfPickup: true, pickupOtp: null, pickupToken: null },
    money: {
      currency: "INR" as const,
      lines: [
        { itemIndex: 0, amountPaise: 10000, catalogPaise: null, offerLabel: null },
        { itemIndex: 1, amountPaise: 25050, catalogPaise: null, offerLabel: null },
      ],
      subtotalPaise: 35050,
      packagingPaise: 0,
      discountPaise: 0,
      taxesPaise: 0,
      totalPaise: 35050,
      paymentMethod: null,
      paymentStatus: null,
    },
  };
}

/** Owner/manager sends a test print (both tickets) to a printer through the real job path. */
export async function testPrint(sql: Sql, actor: KotActor, input: { printerId: number; requestId: string }) {
  requireManager(actor);
  if (!/^[A-Za-z0-9-]{8,64}$/.test(input.requestId)) throw new KotError(400, "invalid_request_id");
  const [p] = await sql`SELECT p.id, ms.store_name FROM store_printers p JOIN merchant_stores ms ON ms.id = p.store_id
                        WHERE p.id = ${input.printerId} AND p.store_id = ${actor.storeId} AND p.removed_at IS NULL`;
  if (!p) throw new KotError(404, "printer_not_found");
  const snap = testPrintSnapshot((p.store_name as string | null) ?? null, new Date());
  const idem = `test:${actor.storeId}:${input.requestId}`;
  const jobId = await sql.begin(async (tx) => {
    await setActor(tx, { type: "USER", id: userActorId(actor), reason: "TEST_PRINT" });
    const [row] = await tx`
      INSERT INTO kot_print_jobs (store_id, job_kind, trigger_source, idempotency_key, tickets, pending_tickets, snapshot,
                                  snapshot_version, snapshot_at, target_printer_id, requested_by_user, requested_by_role, requested_by_staff)
      VALUES (${actor.storeId}, 'TEST_PRINT', 'manual', ${idem}, ARRAY['MANAGER','KITCHEN']::text[], ARRAY['MANAGER','KITCHEN']::text[],
              ${JSON.stringify(snap)}::text::jsonb, 1, now(), ${input.printerId}, ${actor.userSub}, ${actor.role}, ${actor.staffId})
      ON CONFLICT (idempotency_key) DO NOTHING
      RETURNING id`;
    if (row) return Number(row.id);
    const [existing] = await tx`SELECT id FROM kot_print_jobs WHERE idempotency_key = ${idem} AND store_id = ${actor.storeId}`;
    if (!existing) throw new KotError(409, "request_id_conflict");
    return Number(existing.id);
  });
  await routeJob(sql, jobId);
  return { jobId: String(jobId) };
}
