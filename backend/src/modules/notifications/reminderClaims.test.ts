/**
 * How a NotificationService.send result is recorded in the reminder send ledger.
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { isReminderLedgerMissing, reminderOutcome } from "./reminderClaims.js";
import type { SendResult } from "./types.js";

const base: SendResult = { queued: 0, skipped: 0, failedSync: 0, notificationIds: [] };

describe("reminderOutcome", () => {
  test("a queued delivery is sent and keeps the first notification id", () => {
    assert.deepEqual(reminderOutcome({ ...base, queued: 2, notificationIds: ["n-1", "n-2"] }), {
      status: "sent",
      notificationId: "n-1",
      error: null,
    });
  });

  test("quiet hours defer the reminder instead of dropping it", () => {
    assert.deepEqual(reminderOutcome({ ...base, skipped: 1, skipReason: "quiet_hours" }), {
      status: "deferred",
      notificationId: null,
      error: "quiet_hours",
    });
  });

  test("a failed send is failed with its reason, so it can be retried", () => {
    assert.deepEqual(reminderOutcome({ ...base, failedSync: 1, skipReason: "template_missing" }), {
      status: "failed",
      notificationId: null,
      error: "template_missing",
    });
    assert.equal(reminderOutcome({ ...base, failedSync: 1 }).error, "send_failed");
  });

  test("no device, opted out, or already sent is skipped, never retried", () => {
    assert.equal(reminderOutcome({ ...base, skipReason: "no_recipients" }).status, "skipped");
    assert.equal(reminderOutcome({ ...base, skipReason: "no_recipients" }).error, "no_recipients");
    assert.equal(reminderOutcome({ ...base, skipped: 1 }).error, "preferences");
    assert.equal(reminderOutcome(base).error, "already_sent");
  });
});

describe("isReminderLedgerMissing", () => {
  const missing = 'relation "public.notification_reminder_sends" does not exist';
  test("matches the ledger table's undefined-table error, also when drizzle wraps it", () => {
    assert.equal(isReminderLedgerMissing({ code: "42P01", message: missing }), true);
    assert.equal(isReminderLedgerMissing({ message: "Failed query", cause: { code: "42P01", message: missing } }), true);
  });

  test("another missing table or column is a real error, not a paused ledger", () => {
    assert.equal(isReminderLedgerMissing({ code: "42P01", message: 'relation "public.customer_wallets" does not exist' }), false);
    assert.equal(isReminderLedgerMissing({ code: "42703", message: "column ms.status does not exist" }), false);
    assert.equal(isReminderLedgerMissing(new Error("ECONNRESET")), false);
  });

  test("a drizzle wrapper whose query text names the ledger does not hide another missing table", () => {
    const wrapped = {
      message: "Failed query: SELECT ... FROM public.customer_wallet w ... public.notification_reminder_sends r ...",
      cause: { code: "42P01", message: 'relation "public.customer_wallet" does not exist' },
    };
    assert.equal(isReminderLedgerMissing(wrapped), false);
  });
});
