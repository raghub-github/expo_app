import { test, mock } from "node:test";
import assert from "node:assert/strict";

const kv: Record<string, string> = {};
mock.module("@react-native-async-storage/async-storage", {
  defaultExport: {
    getItem: async (k: string) => (k in kv ? kv[k] : null),
    setItem: async (k: string, v: string) => {
      kv[k] = v;
    },
    removeItem: async (k: string) => {
      delete kv[k];
    },
  },
});
mock.module("react-native", { namedExports: { Platform: { OS: "web" } } });

const load = () => import("./notificationInboxSnapshot");
const items = [{ notification_id: "n1" }, { notification_id: "n2" }];

test("D-5: the detail reuses the list's page for the same customer within a minute", async () => {
  const { rememberInboxPage, inboxPageForDetail, clearInboxSnapshot } = await load();
  clearInboxSnapshot();
  rememberInboxPage(items, 1_000, "cust-A");
  assert.deepEqual(inboxPageForDetail("n2", 1_000 + 59_000, "cust-A"), items);
  assert.deepEqual(inboxPageForDetail("n1", 1_000 + 60_000, "cust-A"), items);
});

test("D-5: another customer, no customer, stale page, or unknown id → load from the network", async () => {
  const { rememberInboxPage, inboxPageForDetail, clearInboxSnapshot } = await load();
  clearInboxSnapshot();
  rememberInboxPage(items, 1_000, "cust-A");
  assert.equal(inboxPageForDetail("n1", 2_000, "cust-B"), null);
  assert.equal(inboxPageForDetail("n1", 2_000, null), null);
  assert.equal(inboxPageForDetail("n1", 1_000 + 60_001, "cust-A"), null);
  assert.equal(inboxPageForDetail("n1", 500, "cust-A"), null, "clock went backwards");
  assert.equal(inboxPageForDetail("n9", 2_000, "cust-A"), null, "push tap for a newer notification");
  assert.equal(inboxPageForDetail("", 2_000, "cust-A"), null);
  clearInboxSnapshot();
  assert.equal(inboxPageForDetail("n1", 2_000, "cust-A"), null);
});

test("D-5: nothing is remembered without a signed-in customer, and a copy is returned", async () => {
  const { rememberInboxPage, inboxPageForDetail, clearInboxSnapshot } = await load();
  clearInboxSnapshot();
  rememberInboxPage(items, 1_000, "cust-A");
  rememberInboxPage(items, 1_100, null);
  assert.equal(inboxPageForDetail("n1", 1_200, "cust-A"), null, "signed-out load replaces the old page");
  const source = [{ notification_id: "n1" }];
  rememberInboxPage(source, 1_000, "cust-A");
  source.push({ notification_id: "late" });
  const got = inboxPageForDetail<{ notification_id: string }>("n1", 1_000, "cust-A");
  assert.equal(got?.length, 1);
  got?.push({ notification_id: "x" });
  assert.equal(inboxPageForDetail("n1", 1_000, "cust-A")?.length, 1);
});
