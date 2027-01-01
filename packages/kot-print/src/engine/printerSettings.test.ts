import { test } from "node:test";
import assert from "node:assert/strict";
import { CUT_CHOICES, DARKNESS_CHOICES, DARKNESS_METHOD_CHOICES, FEED_CHOICES, describeAttempt, printerUsedWithoutDefault, ticketNames } from "./printerSettings";
import { defaultPrinterProfile, normalisePrinterProfile } from "./nativeSupport";

const printer = (id: number, o: Partial<{ connectionType: string; status: string; hostOnline: boolean; lastConnectedAt: string | null }> = {}) => ({
  id,
  hostDeviceId: id * 10,
  connectionType: "BLUETOOTH_CLASSIC",
  status: "CONNECTED",
  hostOnline: true,
  lastConnectedAt: "2026-01-01T10:00:00Z",
  ...o,
});

test("without a default the most recently connected printer is used, never an away or simulated one", () => {
  const list = [
    printer(1),
    printer(2, { lastConnectedAt: "2026-01-01T11:00:00Z" }),
    printer(3, { lastConnectedAt: "2026-01-01T12:00:00Z", status: "DISCONNECTED" }),
    printer(4, { lastConnectedAt: "2026-01-01T13:00:00Z", hostOnline: false }),
    printer(5, { lastConnectedAt: "2026-01-01T14:00:00Z", connectionType: "SIMULATED" }),
  ];
  assert.equal(printerUsedWithoutDefault(list)?.id, 2);
  assert.equal(printerUsedWithoutDefault(list.slice(2)), null);
  // The same order as the server: allowed device first, direct printer before a print dialog.
  assert.equal(printerUsedWithoutDefault(list, [{ id: 10, remotePrintAllowed: true }])?.id, 1);
  assert.equal(printerUsedWithoutDefault([printer(1), printer(6, { connectionType: "BROWSER", lastConnectedAt: "2026-01-01T15:00:00Z" })])?.id, 1);
});

test("every choice offered is a value the printer profile accepts", () => {
  const base = defaultPrinterProfile(80);
  for (const c of DARKNESS_CHOICES) assert.equal(normalisePrinterProfile({ ...base, density: c.value }, 80).density, c.value);
  for (const c of DARKNESS_METHOD_CHOICES) assert.equal(normalisePrinterProfile({ ...base, densityCommand: c.value }, 80).densityCommand, c.value);
  for (const c of FEED_CHOICES) assert.equal(normalisePrinterProfile({ ...base, feedLines: c.value }, 80).feedLines, c.value);
  for (const c of CUT_CHOICES) assert.equal(normalisePrinterProfile({ ...base, cut: c.value }, 80).cut, c.value);
});

test("an attempt reads as one audit line, and an unfinished one never claims a print", () => {
  const a = {
    attemptNo: 2, deviceId: 7, deviceName: "Counter phone", printerId: 9, printerName: "Kitchen", transport: "BLUETOOTH_CLASSIC",
    ticketsRequested: ["MANAGER", "KITCHEN"], ticketsDone: ["MANAGER"], state: "PARTIALLY_PRINTED", errorCode: "DISCONNECTED", errorMessage: null,
    claimedAt: "t1", sendStartedAt: "t2", finishedAt: "t3",
  };
  assert.equal(
    describeAttempt(a, (s) => s),
    "Attempt 2 · Counter phone #7 · Kitchen #9 (bluetooth classic) · taken t1 · sending t2 · finished t3 · printed: Merchant ticket · problem: DISCONNECTED",
  );
  assert.match(describeAttempt({ ...a, ticketsDone: [], finishedAt: null, errorCode: null }, (s) => s), /not finished · nothing confirmed printed$/);
  assert.equal(ticketNames(["MANAGER", "KITCHEN"]), "Merchant ticket, Kitchen ticket");
});
