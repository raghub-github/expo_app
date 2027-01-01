/**
 * The reminder poller fails closed: if the send ledger (migration 0682) is missing, or the
 * selection query fails, nothing is sent.
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { remindLowWallet, remindMerchantSubscriptions, type ReminderDeps } from "./reminderPoller.js";

function failingDeps(error: Error & { code?: string }): { deps: ReminderDeps; sends: () => number } {
  let sends = 0;
  const sql = (async () => {
    throw error;
  }) as unknown as ReminderDeps["sql"];
  const send = (async () => {
    sends += 1;
    return { queued: 1, skipped: 0, failedSync: 0, notificationIds: ["x"] };
  }) as ReminderDeps["send"];
  return { deps: { sql, send, now: () => new Date("2027-01-01T06:00:00Z") }, sends: () => sends };
}

describe("reminder poller without its send ledger", () => {
  test("sends nothing when notification_reminder_sends is missing", async () => {
    const err = Object.assign(new Error('relation "public.notification_reminder_sends" does not exist'), { code: "42P01" });
    const sub = failingDeps(err);
    assert.equal(await remindMerchantSubscriptions(sub.deps), 0);
    assert.equal(sub.sends(), 0);
    const wallet = failingDeps(err);
    assert.equal(await remindLowWallet(wallet.deps), 0);
    assert.equal(wallet.sends(), 0);
  });

  test("sends nothing when the selection query fails for another reason", async () => {
    const err = Object.assign(new Error("column ms.status does not exist"), { code: "42703" });
    const sub = failingDeps(err);
    assert.equal(await remindMerchantSubscriptions(sub.deps), 0);
    assert.equal(sub.sends(), 0);
  });
});
