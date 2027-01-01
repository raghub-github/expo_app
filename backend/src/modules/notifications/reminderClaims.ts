/**
 * Send ledger for lifecycle reminders (public.notification_reminder_sends, migration 0682).
 *
 * A reminder is claimed with an INSERT keyed by its idempotency key before anything is sent, so
 * two pollers (two backend instances, or a tick that overlaps the next one) cannot both send it.
 * The outcome of the send is then written to the same row. Nothing here is held in memory.
 *
 * Retry rules:
 *   failed   → may be claimed again 15 minutes later, at most MAX_REMINDER_ATTEMPTS attempts
 *   deferred → quiet hours; may be claimed again 10 minutes later, not counted as an attempt
 *   sent / skipped / claimed → never claimed again (a row left "claimed" by a crash stays that
 *   way: the reminder may not have been delivered, but it is never sent twice)
 */
import type postgres from "postgres";
import type { SendResult } from "./types.js";

type Sql = ReturnType<typeof postgres>;

export const MAX_REMINDER_ATTEMPTS = 3;

export type ReminderClaim = "claimed" | "taken";

/** The ledger table is not in this database (migration 0682 not applied): 42P01 naming it. */
export function isReminderLedgerMissing(err: unknown): boolean {
  // Read the message of the error that carries the SQLSTATE: a drizzle wrapper's own message
  // holds the whole query text, which names this table even when another one is missing.
  let e: unknown = err;
  for (let depth = 0; depth < 4 && e != null && typeof e === "object"; depth += 1) {
    const { code, message } = e as { code?: unknown; message?: unknown };
    if (code === "42P01") {
      return typeof message === "string" && /"(?:public\.)?notification_reminder_sends"/.test(message);
    }
    e = (e as { cause?: unknown }).cause;
  }
  return false;
}

/**
 * Claim one reminder. "claimed": this caller must send it and then call finishReminderSend.
 * "taken": another caller owns it, or it already ended (sent, skipped, or out of attempts).
 * Throws when the ledger cannot be written; callers must not send in that case.
 */
export async function claimReminderSend(
  sql: Sql,
  args: { reminderKey: string; templateCode: string; recipient: string },
): Promise<ReminderClaim> {
  const rows = (await sql`
    INSERT INTO public.notification_reminder_sends (reminder_key, template_code, recipient, status, attempts)
    VALUES (${args.reminderKey}, ${args.templateCode}, ${args.recipient}, 'claimed', 1)
    ON CONFLICT (reminder_key) DO UPDATE SET
      status = 'claimed',
      attempts = notification_reminder_sends.attempts
        + CASE WHEN notification_reminder_sends.status = 'failed' THEN 1 ELSE 0 END,
      updated_at = now()
    WHERE (
        notification_reminder_sends.status = 'failed'
        AND notification_reminder_sends.attempts < ${MAX_REMINDER_ATTEMPTS}
        AND notification_reminder_sends.updated_at < now() - interval '15 minutes'
      ) OR (
        notification_reminder_sends.status = 'deferred'
        AND notification_reminder_sends.updated_at < now() - interval '10 minutes'
      )
    RETURNING reminder_key
  `) as unknown as Array<{ reminder_key: string }>;
  return rows.length > 0 ? "claimed" : "taken";
}

export type ReminderOutcome = {
  status: "sent" | "skipped" | "deferred" | "failed";
  notificationId: string | null;
  error: string | null;
};

/** Map what NotificationService.send returned onto the ledger status. */
export function reminderOutcome(result: SendResult): ReminderOutcome {
  const notificationId = result.notificationIds[0] ?? null;
  if (result.queued > 0) return { status: "sent", notificationId, error: null };
  if (result.skipReason === "quiet_hours") return { status: "deferred", notificationId: null, error: "quiet_hours" };
  if (result.failedSync > 0) {
    return { status: "failed", notificationId: null, error: (result.skipReason ?? "send_failed").slice(0, 300) };
  }
  // Nothing queued and nothing failed: no device, opted out, or NotificationService's own
  // idempotency check found the same key already sent.
  const reason = result.skipReason ?? (result.skipped > 0 ? "preferences" : "already_sent");
  return { status: "skipped", notificationId: null, error: reason.slice(0, 300) };
}

/** Record the outcome of a claimed reminder. Only a row still "claimed" is changed. */
export async function finishReminderSend(sql: Sql, reminderKey: string, outcome: ReminderOutcome): Promise<void> {
  await sql`
    UPDATE public.notification_reminder_sends SET
      status = ${outcome.status},
      notification_id = ${outcome.notificationId},
      last_error = ${outcome.error},
      sent_at = CASE WHEN ${outcome.status}::text = 'sent' THEN now() ELSE sent_at END,
      updated_at = now()
    WHERE reminder_key = ${reminderKey}
      AND status = 'claimed'
  `;
}
